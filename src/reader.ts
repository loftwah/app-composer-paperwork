import { PasswordResponses, TextLayer } from "pdfjs-dist";
import {
  LIMITS,
  loadPdf,
  type ReadOnlyPDF,
  type ReadingDocument,
  type OpenDocument,
  type Snapshot,
} from "./document.ts";
import { exportDocument } from "./export.ts";
import { pagePicker } from "./page-picker.ts";
import { findDialog } from "./find.ts";

const get = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const dialog = get<HTMLDialogElement>("reader");
const scroll = get("reading-pages"),
  rail = get("reading-rail");
const position = get<HTMLSelectElement>("reading-position");
const button = (id: string) => get<HTMLButtonElement>(id);
const bar = get("reading-bar");

export function readDocument(
  doc: OpenDocument,
  state: Snapshot,
  start: number,
  fraction: number,
  edit: (index: number, fraction: number) => void,
) {
  showReader(doc, {
    state,
    start,
    fraction,
    edit,
    exportCopy: () => exportDocument(doc, state),
  });
}

function showReader(
  doc: ReadingDocument,
  mode:
    | { notice: string }
    | {
        state: Snapshot;
        start: number;
        fraction: number;
        edit: (index: number, fraction: number) => void;
        exportCopy: () => Promise<Uint8Array>;
      },
) {
  if (dialog.open) throw Error("Close the reader first.");
  const { state, start, fraction, edit, exportCopy, notice } =
    "notice" in mode
      ? {
          ...mode,
          start: 0,
          fraction: 0,
          edit: undefined,
          exportCopy: undefined,
          state: undefined,
        }
      : { ...mode, notice: "" };
  get("reading-notice").hidden = !notice;
  get("reading-notice").textContent = notice;
  button("reading-edit").hidden = !edit;
  let active = true,
    current = start,
    zoom = 1,
    width = 0,
    height = 0;
  // A short landscape page can share the viewport with the next page.
  // Keep a deliberate jump selected until the reader scrolls vertically.
  let jumpTop: number | undefined;
  let job: ReturnType<typeof loadPdf> | undefined;
  let releaseRail: (() => void) | undefined;
  let resize: ResizeObserver | undefined;
  let cancel: (() => void) | undefined;
  let raf = 0,
    zoomTimer = 0;
  const sheets: HTMLElement[] = [];
  const hit = document.createElement("div");
  hit.className = "reading-hit";
  hit.setAttribute("aria-hidden", "true");
  const status = get("reading-status");
  status.hidden = false;
  status.textContent = "Preparing your pages…";
  bar.inert = true;
  scroll.hidden = true;
  rail.hidden = true;
  get("reading-name").textContent = doc.name;
  if (!edit) get<HTMLInputElement>("find-input").value = "";
  dialog.showModal();
  const close = () => {
    active = false;
    clearTimeout(zoomTimer);
    cancelAnimationFrame(raf);
    cancel?.();
    resize?.disconnect();
    releaseRail?.();
    void job?.destroy().catch(() => {});
    scroll.onscroll = scroll.onpointerdown = null;
    dialog.onkeydown = dialog.oncancel = null;
    position.onchange = null;
    for (const control of dialog.querySelectorAll("button"))
      control.onclick = null;
    scroll.replaceChildren();
    position.replaceChildren();
    get("reading-name").textContent = "";
    if (!edit) get<HTMLInputElement>("find-input").value = "";
    dialog.close();
  };
  button("reading-close").onclick = close;
  dialog.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  function offset(i: number) {
    const sheet = sheets[i];
    return Math.min(
      1,
      Math.max(
        0,
        (scroll.scrollTop + 12 - sheet.offsetTop) / sheet.offsetHeight,
      ),
    );
  }
  function mark(i: number) {
    if (!sheets[i]) return;
    current = i;
    position.value = String(i);
    const control = rail.children[i] as HTMLElement | undefined;
    if (!control || control.hasAttribute("aria-current")) return;
    rail.querySelector("[aria-current]")?.removeAttribute("aria-current");
    control.setAttribute("aria-current", "page");
    if (
      control.offsetTop < rail.scrollTop ||
      control.offsetTop + control.offsetHeight >
        rail.scrollTop + rail.clientHeight
    )
      rail.scrollTop =
        control.offsetTop - (rail.clientHeight - control.offsetHeight) / 2;
  }
  function jump(i: number, part = 0) {
    if (!sheets[i]) return;
    scroll.scrollTo(
      0,
      sheets[i].offsetTop - 12 + part * sheets[i].offsetHeight,
    );
    jumpTop = scroll.scrollTop;
    mark(i);
    refresh();
  }
  const openFind = findDialog(async (source, i) => {
    if (!active || source !== doc) return false;
    jump(i);
    sheets[i].append(hit);
    return true;
  }, hit);
  const pending = new Set<number>();
  const painted = new Set<number>();
  let running = false,
    revision = 0,
    drawing = -1;
  async function paint() {
    if (running || !job) return;
    running = true;
    try {
      const pdf = await job.promise;
      while (active && pending.size) {
        const i = pending.values().next().value!;
        pending.delete(i);
        const sheet = sheets[i],
          token = revision;
        drawing = i;
        painted.add(i);
        const valid = () => active && token === revision && painted.has(i);
        try {
          const page = await pdf.getPage(i + 1);
          if (!valid()) continue;
          const scale = sheet.clientWidth / doc.viewports[i].width;
          const density = Math.min(
            devicePixelRatio || 1,
            2,
            Math.sqrt(4_000_000 / (sheet.clientWidth * sheet.clientHeight)),
            8192 / Math.max(sheet.clientWidth, sheet.clientHeight),
          );
          const viewport = page.getViewport({ scale: scale * density });
          const canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          const task = page.render({ canvas, viewport });
          cancel = () => task.cancel();
          await task.promise;
          if (!valid()) continue;
          sheet.prepend(canvas);
          const layer = document.createElement("div");
          layer.className = "reading-text";
          const container = document.createElement("div");
          container.style.setProperty(
            "--total-scale-factor",
            String(scale * viewport.userUnit),
          );
          layer.append(container);
          sheet.append(layer);
          const text = new TextLayer({
            container,
            viewport: page.getViewport({ scale }),
            textContentSource: page.streamTextContent(),
          });
          cancel = () => text.cancel();
          await text.render();
        } catch {
          if (valid() && !sheet.querySelector("canvas"))
            sheet.append(
              "Couldn’t display page " +
                (i + 1) +
                (edit ? ". Try the editor." : "."),
            );
        } finally {
          cancel = undefined;
          drawing = -1;
        }
      }
    } finally {
      running = false;
    }
  }
  function clear(i: number) {
    painted.delete(i);
    if (drawing === i) cancel?.();
    const sheet = sheets[i];
    const canvas = sheet.querySelector("canvas");
    if (canvas) canvas.width = canvas.height = 0;
    for (const node of Array.from(sheet.childNodes))
      if (node !== hit) node.remove();
  }
  function refresh() {
    if (!active || !sheets.length) return;
    const top = scroll.scrollTop,
      bottom = top + scroll.clientHeight;
    const visible: number[] = [],
      near: number[] = [];
    // Pages stack vertically and have explicit heights. Find the first
    // page in the buffer using live positions, including after zoom.
    let start = 0, limit = sheets.length;
    while (start < limit) {
      const mid = Math.floor((start + limit) / 2);
      const sheet = sheets[mid];
      if (sheet.offsetTop + sheet.offsetHeight <= top - 400) start = mid + 1;
      else limit = mid;
    }
    let stop = start;
    while (stop < sheets.length) {
      const sheet = sheets[stop];
      const y = sheet.offsetTop;
      if (y >= bottom + 400) break;
      if (y + sheet.offsetHeight > top && y < bottom) visible.push(stop);
      else near.push(stop);
      stop++;
    }
    for (const i of painted) if (i < start || i >= stop) clear(i);
    if (jumpTop !== top) jumpTop = undefined;
    const anchor = top + scroll.clientHeight * 0.45;
    const atEnd = bottom >= scroll.scrollHeight - 2 && top > 0;
    const first = atEnd
      ? visible.at(-1)
      : visible.find(
          (i) => sheets[i].offsetTop + sheets[i].offsetHeight > anchor,
        );
    if (first !== undefined && jumpTop === undefined) mark(first);
    pending.clear();
    // Paint visible pages first. Discard canvases and text outside the buffer.
    for (const i of [...visible, ...near]) if (!painted.has(i)) pending.add(i);
    void paint();
  }
  function layout(part: number) {
    width = scroll.clientWidth;
    height = scroll.clientHeight;
    const target = Math.max(1, Math.min(920, width - 24) * zoom);
    for (const [i, sheet] of sheets.entries()) {
      const v = doc.viewports[i];
      sheet.style.width = target + "px";
      sheet.style.height = Math.max(1, (target * v.height) / v.width) + "px";
    }
    revision++;
    for (const i of painted) clear(i);
    jump(current, part);
  }
  function magnify(value: number) {
    const part = offset(current);
    zoom = Math.max(1, Math.min(3, value));
    button("reading-minus").disabled = zoom <= 1;
    button("reading-plus").disabled = zoom >= 3;
    button("reading-fit").textContent =
      zoom === 1 ? "Fit" : Math.round(zoom * 100) + "%";
    layout(part);
  }
  async function prepare() {
    try {
      if (exportCopy) {
        const bytes = await exportCopy();
        if (!active) return;
        job = loadPdf(bytes);
      } else {
        job = doc.pdf.loadingTask;
      }
      const pdf = await job.promise;
      if (!active) return;
      const reader = { ...doc, pdf };
      status.hidden = true;
      scroll.hidden = false;
      rail.hidden = pdf.numPages < 2;
      for (let i = 0; i < pdf.numPages; i++) {
        const sheet = document.createElement("section");
        sheet.setAttribute("aria-label", "Page " + (i + 1));
        sheet.dataset.page = String(i + 1);
        sheets.push(sheet);
        scroll.append(sheet);
        position.add(new Option(`Page ${i + 1} of ${pdf.numPages}`, String(i)));
      }
      if (!rail.hidden)
        releaseRail = pagePicker(rail, reader, state, -1, (i) => jump(i));
      position.onchange = () => jump(Number(position.value));
      if (edit)
        button("reading-edit").onclick = () => {
          const part = offset(current);
          close();
          edit(current, part);
        };
      button("reading-minus").disabled = true;
      button("reading-plus").disabled = false;
      button("reading-fit").textContent = "Fit";
      button("reading-minus").onclick = () => magnify(zoom - 0.25);
      button("reading-plus").onclick = () => magnify(zoom + 0.25);
      button("reading-fit").onclick = () => magnify(1);
      button("reading-find").onclick = () => openFind(doc, current);
      dialog.onkeydown = (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
          e.preventDefault();
          openFind(doc, current);
        }
      };
      scroll.onpointerdown = () => hit.replaceChildren();
      scroll.onscroll = () => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(refresh);
      };
      bar.inert = false;
      layout(fraction);
      scroll.focus({ preventScroll: true });
      resize = new ResizeObserver(() => {
        if (width === scroll.clientWidth && height === scroll.clientHeight)
          return;
        clearTimeout(zoomTimer);
        zoomTimer = window.setTimeout(() => {
          if (active) layout(offset(current));
        }, 100);
      });
      resize.observe(scroll);
    } catch (error) {
      if (active)
        status.textContent =
          error instanceof Error
            ? error.message
            : "Couldn’t prepare the pages. Close to return to the editor.";
    }
  }
  void prepare();
}

// Keep the original PDF.js task outside the editor and every export path.
export async function readOriginal(
  bytes: Uint8Array,
  name: string,
  reason: ReadOnlyPDF,
) {
  const modal = get<HTMLDialogElement>("prepare-reader");
  const form = get<HTMLFormElement>("pdf-unlock");
  const password = get<HTMLInputElement>("pdf-password");
  const progress = get("prepare-progress");
  const task = loadPdf(bytes);
  let cancelled = false,
    handedOff = false;
  const cancel = () => {
    cancelled = true;
    void task.destroy().catch(() => {});
  };
  button("prepare-cancel").onclick = cancel;
  modal.oncancel = (e) => {
    e.preventDefault();
    cancel();
  };
  get("prepare-name").textContent = name;
  progress.textContent = "Opening PDF…";
  modal.showModal();
  task.onPassword = (submit: (value: string) => void, code: number) => {
    if (cancelled) return;
    progress.textContent =
      code === PasswordResponses.INCORRECT_PASSWORD
        ? "That password didn’t work. Try again."
        : "Enter the password to read this PDF on this device.";
    form.hidden = false;
    password.focus();
    form.onsubmit = (e) => {
      e.preventDefault();
      form.hidden = true;
      progress.textContent = "Opening PDF…";
      submit(password.value);
      password.value = "";
    };
  };
  try {
    const pdf = await task.promise;
    if (cancelled) return;
    let notice = reason.message;
    if (reason.checkEncryption) {
      const { info } = await pdf.getMetadata();
      if (cancelled) return;
      const metadata = info as {
        EncryptFilterName?: string;
        IsXFAPresent?: boolean;
      };
      if (!metadata.EncryptFilterName || metadata.IsXFAPresent) throw reason;
      notice = "This PDF is encrypted. Use an unprotected copy to edit it.";
    }
    if (pdf.numPages > LIMITS.readPages)
      throw new RangeError("Choose a PDF with up to 500 pages to read.");
    const viewports: ReadingDocument["viewports"] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      if (cancelled) return;
      if (i === 1 || i % 20 === 0)
        progress.textContent =
          "Preparing page " + i + " of " + pdf.numPages + "…";
      const page = await pdf.getPage(i);
      const v = page.getViewport({ scale: 1 });
      if (
        v.width > LIMITS.edge ||
        v.height > LIMITS.edge ||
        !(v.width > 0 && v.height > 0)
      )
        throw new RangeError("A page is too large to display.");
      viewports.push(v);
    }
    if (cancelled) return;
    modal.close();
    showReader(
      { pdf, name, viewports, widgets: viewports.map(() => []) },
      { notice: "Read only. " + notice },
    );
    handedOff = true;
  } catch (error) {
    if (!cancelled) {
      if (error instanceof RangeError) throw error;
      if (reason.checkEncryption) throw reason;
      throw Error("Couldn’t display this PDF. Try another copy.");
    }
  } finally {
    modal.close();
    get("prepare-name").textContent = "";
    password.value = "";
    form.hidden = true;
    form.onsubmit = modal.oncancel = button("prepare-cancel").onclick = null;
    task.onPassword = () => {};
    if (!handedOff && !cancelled) await task.destroy().catch(() => {});
  }
}
