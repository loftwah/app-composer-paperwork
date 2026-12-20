import { previewCopy } from "./copy-preview.ts";
import {
  LIMITS,
  loadPdf,
  type OpenDocument,
  type Snapshot,
} from "./document.ts";
import { exportDocument } from "./export.ts";
import {
  importFile,
  makeCopy,
  rangeIndexes,
  renderSheet,
  type Sheet,
  type Source,
} from "./page-copy.ts";

const get = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const button = (id: string) => get<HTMLButtonElement>(id);
const dialog = get<HTMLDialogElement>("organiser"),
  grid = get("sheet-grid"),
  message = get("sheet-status");
const range = get<HTMLInputElement>("sheet-range"),
  format = get<HTMLSelectElement>("sheet-format"),
  move = get<HTMLSelectElement>("move-page");
const files = get<HTMLInputElement>("extra-files");
type Plan = { pages: Sheet[]; at: number };
let plan: Plan = { pages: [], at: 0 },
  saved = plan,
  locked = false,
  generation = 0;
const history: Plan[] = [],
  future: Plan[] = [],
  sources: Source[] = [];
const previews = new WeakMap<Sheet, HTMLCanvasElement>();
let observer: IntersectionObserver | undefined;
let painting = false;
let dragging: number | undefined;
const pending = new Set<HTMLButtonElement>();
async function paint() {
  if (painting) return;
  painting = true;
  try {
    while (pending.size) {
      const control = pending.values().next().value!;
      pending.delete(control);
      if (!control.isConnected) continue;
      const sheet = plan.pages[Number(control.value)];
      const frame = control.querySelector("span")!;
      try {
        const preview =
          previews.get(sheet) ?? (await renderSheet(sheet, 280, 1)).canvas;
        previews.set(sheet, preview);
        if (control.isConnected) frame.replaceChildren(preview);
      } catch {
        frame.textContent = "Preview unavailable";
      }
    }
  } finally {
    painting = false;
  }
}
// Blank means all. An explicit selection follows the same sheets through
// moves, replacements and undo, preserving the order and any repeated pages.
const missingPage = "A chosen page was removed. Undo or enter a new range.";
let chosen: symbol[] | undefined;
function selectedSheets() {
  if (!chosen) {
    if (range.value.trim())
      throw Error(
        "Use page numbers in the list, such as 1, 3-5. Choose up to 100 pages.",
      );
    return plan.pages;
  }
  return chosen.map((id) => {
    const sheet = plan.pages.find((s) => s.id === id);
    if (!sheet) throw Error(missingPage);
    return sheet;
  });
}
let enteredPositions = "";
button("range-pick").onclick = () => {
  range.value = range.value.trim() ? "" : String(plan.at + 1);
  range.dispatchEvent(new Event("input"));
};
range.oninput = () => {
  chosen = undefined;
  message.textContent = "";
  try {
    if (range.value.trim()) {
      const indexes = rangeIndexes(range.value, plan.pages.length);
      enteredPositions = indexes.map((i) => i + 1).join(",");
      chosen = indexes.map((i) => plan.pages[i].id);
    }
  } catch {
    /* Show invalid input in the range control while typing. */
  }
  note();
};
function note() {
  let selected: Sheet[] = [];
  let invalid = false;
  try {
    selected = selectedSheets();
  } catch {
    invalid = true;
  }
  const masked = plan.pages.some((s) => s.masks.length);
  range.setAttribute("aria-invalid", String(invalid));
  const included = new Set(selected);
  Array.from(grid.children).forEach((el, i) =>
    el.classList.toggle("excluded", !invalid && !included.has(plan.pages[i])),
  );
  button("sheet-preview").hidden = masked;
  button("sheet-save").textContent = masked ? "Review copy" : "Download copy";
  get("sheet-count").textContent = invalid
    ? "Check range"
    : selected.length === 1
      ? "1 page to save"
      : selected.length + " pages to save";
  if (!plan.pages.length) get("sheet-count").textContent = "";
  button("range-pick").textContent = range.value.trim()
    ? "All pages"
    : "This page";
  button("range-pick").disabled = locked || !plan.pages.length;
  get("sheet-note").hidden = !plan.pages.length;
  get("sheet-note").textContent = masked
    ? "All pages become images. Check the redactions before downloading."
    : format.value === "compact"
      ? "Compact turns every page into a JPEG. Preview the file size before downloading."
      : "Pages with fields or annotations become images. Use Save PDF in the editor to keep fields editable.";
}
function sync() {
  const n = plan.pages.length;
  button("sheet-undo").disabled = !history.length || locked;
  button("sheet-redo").disabled = !future.length || locked;
  button("add-files").disabled = locked || n >= LIMITS.pages;
  button("duplicate-page").disabled = n >= LIMITS.pages;
  button("remove-page").disabled = n < 2;
  button("sheet-preview").disabled = button("sheet-save").disabled =
    locked || !n;
  get("sheet-actions").hidden = !n;
  get("sheet-discard").inert = locked;
  get("sheet-actions").inert = locked;
  grid.inert = locked;
  range.disabled = format.disabled = locked || !n;
  button("organiser-close").disabled = locked;

  note();
}
function select(index: number, focus = false) {
  const old = grid.querySelector('[aria-pressed="true"]');
  old?.setAttribute("aria-pressed", "false");
  plan = { ...plan, at: index };
  const element = grid.children[index] as HTMLButtonElement | undefined;
  element?.setAttribute("aria-pressed", "true");
  move.value = String(index);
  if (focus) {
    element?.focus({ preventScroll: true });
    element?.scrollIntoView({ block: "nearest" });
  }
}
function draw(focus = true) {
  observer?.disconnect();
  pending.clear();
  grid.replaceChildren();
  observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.target.isConnected) continue;
        const target = e.target as HTMLButtonElement;
        if (e.isIntersecting) pending.add(target);
        else pending.delete(target);
      }
      void paint();
    },
    { root: grid, rootMargin: "150px" },
  );
  move.replaceChildren();
  if (!plan.pages.length)
    grid.textContent =
      "Choose PDFs, PNGs or JPEGs to make one PDF. Up to 30 MB and 100 pages in total.";
  plan.pages.forEach((sheet, i) => {
    const b = document.createElement("button");
    b.value = String(i);
    b.setAttribute("aria-pressed", "false");
    b.onclick = () => select(i);
    b.draggable = true;
    b.ondragstart = (e) => {
      if (locked || !e.dataTransfer) return;
      dragging = i;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", String(i + 1));
    };
    b.ondragover = (e) => {
      if (dragging === undefined) return;
      e.preventDefault();
      b.classList.add("drop-target");
    };
    b.ondragleave = () => b.classList.remove("drop-target");
    b.ondragend = () => {
      dragging = undefined;
      b.classList.remove("drop-target");
    };
    b.ondrop = (e) => {
      if (dragging === undefined) return;
      e.preventDefault();
      b.classList.remove("drop-target");
      moveTo(dragging, i);
      dragging = undefined;
    };
    const preview = document.createElement("span"),
      label = document.createElement("strong"),
      name = document.createElement("small");
    label.textContent =
      "Page " + (i + 1) + (sheet.masks.length ? " · Redacted" : "");
    name.textContent = sheet.source.name + " · " + (sheet.index + 1);
    b.title = name.textContent;
    b.append(preview, label, name);
    grid.append(b);
    move.add(new Option(String(i + 1), String(i)));
    observer!.observe(b);
  });
  select(plan.at, focus);
  sync();
}
function change(next: Plan) {
  if (locked) return;
  history.push(plan);
  if (history.length > 45) history.shift();
  future.length = 0;
  plan = next;
  changed();
}
function changed() {
  const keep = new Set(
    [plan, ...history, ...future].flatMap((p) => p.pages.map((s) => s.source)),
  );
  for (let i = sources.length - 1; i >= 0; i--) {
    if (!keep.has(sources[i])) dispose(sources.splice(i, 1)[0]);
  }
  message.textContent = "";
  if (chosen) {
    const numbers = chosen.map(
      (id) => plan.pages.findIndex((s) => s.id === id) + 1,
    );
    if (numbers.includes(0)) message.textContent = missingPage;
    else if (numbers.join(",") !== enteredPositions) {
      enteredPositions = range.value = numbers.join(",");
      message.textContent = "Page numbers updated to keep your selection.";
    }
  }
  get("sheet-discard").hidden = true;
  draw();
}
function replace(sheet: Sheet) {
  const pages = plan.pages.slice();
  pages[plan.at] = sheet;
  change({ pages, at: plan.at });
}
button("sheet-undo").onclick = () => {
  if (history.length) {
    future.push(plan);
    plan = history.pop()!;
    changed();
  }
};
button("sheet-redo").onclick = () => {
  if (future.length) {
    history.push(plan);
    plan = future.pop()!;
    changed();
  }
};
button("turn-page").onclick = () => {
  const s = plan.pages[plan.at];
  replace({
    ...s,
    turn: (s.turn + 90) % 360,
    masks: s.masks.map(({ x, y, w, h }) => ({
      x: 1 - y - h,
      y: x,
      w: h,
      h: w,
    })),
  });
};
button("duplicate-page").onclick = () => {
  const pages = plan.pages.slice();
  pages.splice(plan.at + 1, 0, { ...pages[plan.at], id: Symbol() });
  change({ pages, at: plan.at + 1 });
};
button("remove-page").onclick = () => {
  const pages = plan.pages.slice();
  pages.splice(plan.at, 1);
  change({ pages, at: Math.min(plan.at, pages.length - 1) });
};
move.onchange = () => moveTo(plan.at, Number(move.value));
function moveTo(from: number, at: number) {
  if (from === at || locked) return;
  const pages = plan.pages.slice();
  pages.splice(at, 0, ...pages.splice(from, 1));
  change({ pages, at });
}
function dispose(source: Source) {
  void source.pdf.loadingTask.destroy().catch(() => {});
}
function close() {
  generation++;
  observer?.disconnect();
  pending.clear();
  grid.replaceChildren();
  history.length = future.length = 0;
  dragging = undefined;
  sources.splice(0).forEach(dispose);
  plan = saved = { pages: [], at: 0 };
  dialog.close();
}
export const unsavedPages = () => dialog.open && plan.pages !== saved.pages;
function requestClose() {
  if (locked) return;
  if (!unsavedPages()) return close();
  get("sheet-discard").hidden = false;
  button("keep-sheet").focus();
}
button("keep-sheet").onclick = () => {
  get("sheet-discard").hidden = true;
  button("organiser-close").focus();
};
button("discard-sheet").onclick = () => {
  if (!locked) close();
};
dialog.oncancel = (e) => {
  e.preventDefault();
  requestClose();
};
button("organiser-close").onclick = requestClose;
button("add-files").onclick = () => files.click();
const sheets = (source: Source): Sheet[] =>
  Array.from({ length: source.pdf.numPages }, (_, index) => ({
    id: Symbol(),
    source,
    index,
    turn: 0,
    masks: [],
  }));
files.onchange = async () => {
  const items = Array.from(files.files ?? []);
  files.value = "";
  await appendFiles(items);
};
dialog.ondrop = (e) => {
  e.preventDefault();
  if (!get<HTMLDialogElement>("mask-dialog").open)
    void appendFiles(Array.from(e.dataTransfer?.files ?? []));
};
async function appendFiles(items: File[]) {
  if (!items.length || locked || !dialog.open) return;
  const added: Source[] = [];
  locked = true;
  sync();
  message.textContent = "Opening files…";
  try {
    const used = Array.from(new Set(plan.pages.map((s) => s.source))).reduce(
      (n, s) => n + s.bytes.length,
      0,
    );
    if (
      items.length + plan.pages.length > LIMITS.pages ||
      used + items.reduce((n, f) => n + f.size, 0) > LIMITS.bytes
    )
      throw Error(
        "Choose fewer files. The combined limit is 30 MB and 100 pages.",
      );
    let size = used,
      count = plan.pages.length;
    for (const file of items) {
      const source = await importFile(file);
      added.push(source);
      size += source.bytes.length;
      count += source.pdf.numPages;
      if (count > LIMITS.pages || size > LIMITS.bytes)
        throw Error(
          "These files exceed 100 pages or 30 MB. Try a smaller set.",
        );
    }
    sources.push(...added);
    locked = false;
    change({
      pages: plan.pages.concat(added.flatMap(sheets)),
      at: plan.pages.length,
    });
  } catch (error) {
    added.forEach(dispose);
    message.textContent =
      error instanceof Error
        ? error.message
        : "Couldn’t open those files. Try a different copy.";
  } finally {
    locked = false;
    sync();
  }
}
format.onchange = () => {
  message.textContent = "";
  note();
};
button("sheet-preview").onclick = () => prepare(true);
button("sheet-save").onclick = () => prepare(false);
async function prepare(preview: boolean) {
  if (locked) return;
  locked = true;
  sync();
  try {
    const selected = selectedSheets();
    const masked = selected.some((s) => s.masks.length);
    const review = plan.pages.some((s) => s.masks.length);
    const bytes = await makeCopy(
      selected,
      format.value === "compact",
      (n) =>
        (message.textContent =
          "Preparing page " + n + " of " + selected.length + "…"),
      review,
    );
    const filename = masked
      ? "redacted-copy.pdf"
      : selected[0].source.name.replace(/\.[^.]+$/, "") + "-copy.pdf";
    const download = () => {
      const url = URL.createObjectURL(
        new Blob([bytes as BlobPart], { type: "application/pdf" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      if (
        selected.length === plan.pages.length &&
        selected.every((s, i) => s === plan.pages[i])
      )
        saved = plan;
      message.textContent =
        "Download started · " +
        selected.length +
        (selected.length === 1 ? " page" : " pages") +
        " · " +
        Math.ceil(bytes.length / 1024) +
        " KB";
    };
    if (preview || review) {
      message.textContent = "";
      previewCopy(bytes, selected, filename, download, plan.pages);
    } else download();
  } catch (e) {
    message.textContent =
      e instanceof Error
        ? e.message
        : "Couldn’t create that copy. Try fewer pages.";
  } finally {
    locked = false;
    sync();
  }
}
export async function organise(
  doc?: OpenDocument,
  state?: Snapshot,
  current = 0,
) {
  if (dialog.open) return;
  generation++;
  chosen = undefined;
  range.value = "";
  format.value = "standard";
  get("sheet-discard").hidden = true;
  message.textContent = "";
  dialog.showModal();
  if (!doc || !state) {
    draw(false);
    return;
  }
  locked = true;
  sync();
  message.textContent = "Preparing your pages…";
  try {
    const bytes = await exportDocument(doc, state);
    const task = loadPdf(bytes.slice());
    try {
      const source = { bytes, pdf: await task.promise, name: doc.name };
      sources.push(source);
      plan = saved = { pages: sheets(source), at: current };
    } catch (e) {
      await task.destroy();
      throw e;
    }
    message.textContent = "";
  } catch (e) {
    message.textContent =
      e instanceof Error
        ? e.message
        : "Couldn’t prepare this document. Your edits are still here.";
  } finally {
    locked = false;
    draw();
  }
}

const maskDialog = get<HTMLDialogElement>("mask-dialog"),
  stage = get("mask-stage");
button("mask-page").onclick = async () => {
  const original = plan.pages[plan.at],
    token = ++generation;
  const masks = original.masks.slice();
  stage.replaceChildren();
  maskDialog.showModal();
  button("mask-apply").disabled = button("mask-undo").disabled = true;
  button("mask-cancel").onclick = () => maskDialog.close();
  try {
    const { canvas } = await renderSheet({ ...original, masks: [] }, 2000, 2);
    if (token !== generation || !maskDialog.open) return;
    const paper = document.createElement("div");
    paper.append(canvas);
    stage.append(paper);
    function show() {
      paper.replaceChildren(canvas);
      for (const { x, y, w, h } of masks) {
        const box = document.createElement("span");
        Object.assign(box.style, {
          left: x * 100 + "%",
          top: y * 100 + "%",
          width: w * 100 + "%",
          height: h * 100 + "%",
        });
        paper.append(box);
      }
      button("mask-undo").disabled = !masks.length;
    }
    show();
    let start: { x: number; y: number; id: number } | undefined;
    function position(e: PointerEvent) {
      const rect = canvas.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
        y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
      };
    }
    paper.onpointerdown = (e) => {
      if (start || e.button !== 0) return;
      start = { ...position(e), id: e.pointerId };
      paper.setPointerCapture(e.pointerId);
      masks.push({ ...position(e), w: 0, h: 0 });
    };
    function drag(e: PointerEvent) {
      if (start?.id !== e.pointerId) return;
      const p = position(e);
      masks[masks.length - 1] = {
        x: Math.min(p.x, start.x),
        y: Math.min(p.y, start.y),
        w: Math.abs(p.x - start.x),
        h: Math.abs(p.y - start.y),
      };
      show();
    }
    paper.onpointermove = drag;
    paper.onpointerup = (e) => {
      if (start?.id !== e.pointerId) return;
      drag(e);
      const last = masks.at(-1)!;
      if (!last.w || !last.h) masks.pop();
      start = undefined;
      show();
    };
    paper.onpointercancel = () => {
      if (start) masks.pop();
      start = undefined;
      show();
    };
    button("mask-undo").onclick = () => {
      if (!start) masks.pop();
      show();
    };
    button("mask-apply").disabled = false;
    button("mask-apply").onclick = () => {
      if (start) return;
      replace({ ...original, masks });
      maskDialog.close();
    };
  } catch {
    if (token === generation)
      stage.textContent =
        "Couldn’t display this page. Cancel and try another page.";
  }
};
maskDialog.onclose = () => {
  if (maskDialog.open) return;
  generation++;
  stage.replaceChildren();
  button("mask-undo").onclick = button("mask-apply").onclick = null;
};
