import { Util } from "pdfjs-dist";
import type { TextItem } from "pdfjs-dist/types/src/display/api";
import type { ReadingDocument } from "./document.ts";

type Run = { start: number; end: number; item: TextItem };
type PageText = { text: string; runs: Run[] };

async function readPage(doc: ReadingDocument, index: number): Promise<PageText> {
  const page = await doc.pdf.getPage(index + 1);
  const content = await page.getTextContent();
  const runs: Run[] = [];
  let text = "";
  for (const item of content.items) {
    if (!("str" in item)) continue;
    const start = text.length;
    text += item.str.replace(/\s/g, " ");
    if (item.str.length) runs.push({ start, end: text.length, item });
    if (item.hasEOL) text += "\n";
  }
  return { text, runs };
}

// Approximate a substring's advance within each PDF text run. The viewport
// transform includes the crop origin, page rotation and PDF user units.
function locate(
  doc: ReadingDocument,
  index: number,
  runs: Run[],
  from: number,
  to: number,
  layer: HTMLElement,
) {
  const viewport = doc.viewports[index];
  layer.replaceChildren();
  for (const { start, end, item } of runs) {
    if (!item.str.trim()) continue;
    const [a, b, c, d, x, y] = Util.transform(
      viewport.transform,
      item.transform,
    );
    const angle = Math.atan2(b, a) + (item.dir === "ttb" ? Math.PI / 2 : 0);
    const height = Math.hypot(c, d);
    const width =
      (item.dir === "ttb" ? item.height : item.width) * viewport.userUnit;
    const left = Math.max(0, from - start) / (end - start);
    const right = Math.min(to - start, end - start) / (end - start);
    if (!width || !height) continue;
    const offset = (item.dir === "rtl" ? 1 - right : left) * width;
    const box = document.createElement("span");
    Object.assign(box.style, {
      left: (100 * x) / viewport.width + "%",
      top: (100 * y) / viewport.height + "%",
      width: (100 * width * (right - left)) / viewport.width + "%",
      height: (100 * height) / viewport.height + "%",
      transform: `rotate(${angle}rad) translate(${(100 * offset) / (width * (right - left))}%, -85%)`,
    });
    layer.append(box);
  }
  layer.firstElementChild?.scrollIntoView({
    block: "center",
    inline: "center",
  });
}

export function findDialog(
  jump: (source: ReadingDocument, index: number) => Promise<boolean>,
  layer = document.getElementById("find-layer")!,
) {
  const dialog = document.querySelector<HTMLDialogElement>("#find-dialog")!;
  const input = dialog.querySelector("input")!;
  const list = dialog.querySelector<HTMLElement>("#find-list")!;
  const count = dialog.querySelector<HTMLElement>("#find-count")!;
  const read = dialog.querySelector<HTMLButtonElement>("#read-page")!;
  let generation = 0;
  let timer = 0;
  function reset() {
    generation++;
    clearTimeout(timer);
    list.replaceChildren();
    count.textContent = "";
  }
  function closed() {
    if (dialog.open) return;
    reset();
    input.oninput = read.onclick = null;
  };
  dialog.querySelector<HTMLButtonElement>("#find-close")!.onclick = () =>
    dialog.close();
  input.onkeydown = (event) => {
    if (event.key === "Enter" && !event.isComposing)
      list.querySelector("button")?.click();
  };

  return (doc: ReadingDocument, current: number) => {
    dialog.onclose = closed;
    // Keep plain text for negative searches only while this dialog is open.
    // A hit still uses the page's native runs for selection and highlighting.
    const searchable = new Map<number, string>();
    let remaining = 512 * 1024; // UTF-16 code units, at most 1 MiB of text
    const pages = new Map<number, Promise<PageText>>();
    const pageAt = (i: number) => {
      if (!pages.has(i)) {
        if (pages.size >= 12) pages.delete(pages.keys().next().value!);
        pages.set(i, readPage(doc, i));
      }
      return pages.get(i)!;
    };
    function result(index: number, label: string, after?: () => void) {
      const button = document.createElement("button");
      button.textContent = label;
      button.onclick = async () => {
        dialog.close();
        if (await jump(doc, index)) after?.();
      };
      list.append(button);
      return button;
    }
    async function bookmarks(token: number) {
      try {
        const outline = await doc.pdf.getOutline();
        if (generation !== token) return;
        const queue = [...(outline ?? [])].reverse();
        let scanned = 0;
        while (queue.length && scanned++ < 500) {
          if (generation !== token) return;
          const entry = queue.pop()!;
          for (let i = entry.items.length - 1; i >= 0; i--)
            queue.push(entry.items[i]);
          try {
            const dest =
              typeof entry.dest === "string"
                ? await doc.pdf.getDestination(entry.dest)
                : entry.dest;
            if (!Array.isArray(dest) || !dest.length) continue;
            const index =
              typeof dest[0] === "number"
                ? dest[0]
                : await doc.pdf.getPageIndex(dest[0]);
            if (generation !== token) return;
            if (Number.isInteger(index) && doc.viewports[index])
              result(index, "Page " + (index + 1) + " · " + entry.title);
          } catch {
            /* Skip broken destinations. Never follow external actions. */
          }
          if (generation !== token) return;
        }
        count.textContent = list.childElementCount
          ? queue.length
            ? "Bookmarks from the first 500 entries"
            : "Bookmarks"
          : "No page bookmarks found.";
      } catch {
        if (generation === token)
          count.textContent = "Couldn’t read bookmarks. You can still search.";
      }
    }
    async function search(query: string, token: number) {
      const pattern = new RegExp(
        query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"),
        "giu",
      );
      let empty = 0,
        failed = 0;
      for (let i = 0; i < doc.viewports.length; i++) {
        count.textContent =
          "Searching page " + (i + 1) + " of " + doc.viewports.length + "…";
        try {
          const cached = searchable.get(i);
          if (cached !== undefined && cached.search(pattern) < 0) {
            if (!cached.trim()) empty++;
            continue;
          }
          const { text, runs } = await pageAt(i);
          if (generation !== token) return;
          if (cached === undefined && text.length <= remaining) {
            searchable.set(i, text);
            remaining -= text.length;
          }
          if (!text.trim()) empty++;
          for (const match of text.matchAll(pattern)) {
            const start = match.index,
              end = start + match[0].length;
            const matched = runs.filter(
              (run) => run.end > start && run.start < end,
            );
            const row = result(i, "Page " + (i + 1), () =>
              locate(doc, i, matched, start, end, layer),
            );
            const snippet = document.createElement("span");
            const hit = document.createElement("mark");
            hit.textContent = match[0];
            const before = text
              .slice(Math.max(0, start - 33), start)
              .split("\n")
              .pop()!;
            const following = text.slice(end, end + 45).split("\n")[0];
            snippet.append(
              before.length > 32 ? "…" + before.slice(-32) : before,
              hit,
              following.length > 44 ? following.slice(0, 44) + "…" : following,
            );
            row.append(snippet);
            if (list.childElementCount >= 200) {
              count.textContent =
                "Showing the first 200 matches. Try a longer phrase.";
              return;
            }
          }
        } catch {
          failed++;
        }
        if (generation !== token) return;
      }
      const n = list.childElementCount;
      count.textContent = [
        n ? n + (n === 1 ? " match" : " matches") : "No matches.",
        empty
          ? empty +
            (empty === 1 ? " page has" : " pages have") +
            " no searchable text"
          : "",
        failed ? "Pages skipped after errors – " + failed : "",
      ]
        .filter(Boolean)
        .join(" · ");
    }
    read.textContent = "Read page " + (current + 1) + " as text";
    read.onclick = async () => {
      reset();
      input.value = "";
      const token = generation;
      try {
        const { text } = await pageAt(current);
        if (token !== generation) return;
        count.textContent = text.trim()
          ? "Select any text below to copy it."
          : "This page has no searchable text.";
        const body = document.createElement("div");
        body.textContent = text;
        body.tabIndex = 0;
        list.append(body);
      } catch {
        if (token === generation)
          count.textContent = "Couldn’t read this page.";
      }
    };
    function update() {
      reset();
      const token = generation,
        query = input.value.trim();
      if (query)
        timer = window.setTimeout(() => void search(query, token), 160);
      else void bookmarks(token);
    }
    input.oninput = update;
    dialog.showModal();
    input.select();
    update();
  };
}
