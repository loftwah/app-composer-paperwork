import type { ReadingDocument, Snapshot } from "./document.ts";
import { reviewFields } from "./blank-fields.ts";

// Render only visible original pages. The label carries the live mark count
// because those edits are still separate from the source PDF.
export function pagePicker(
  list: HTMLElement, doc: ReadingDocument, state: Snapshot | undefined, current: number,
  select: (index: number) => void,
) {
  const pending = new Set<HTMLButtonElement>();
  const previewLimit = 24;
  const visible = new Set<HTMLButtonElement>();
  const retained = new Map<HTMLButtonElement, HTMLCanvasElement>();
  let drawing: HTMLButtonElement | undefined;
  // Bound backing stores during long scrolls. Keep nearby revisits cheap
  // and never evict a visible button, even in a large thumbnail grid.
  function trim() {
    if (retained.size <= previewLimit) return;
    for (const [control, canvas] of retained) {
      if (visible.has(control)) continue;
      retained.delete(control);
      canvas.width = canvas.height = 0;
      canvas.remove();
      if (retained.size <= previewLimit) break;
    }
  }
  let active = true;
  let running = false;
  let cancel: (() => void) | undefined;

  async function render() {
    if (running) return;
    running = true;
    while (active && pending.size) {
      const control = pending.values().next().value!;
      pending.delete(control);
      drawing = control;
      const index = Number(control.value);
      const image = control.querySelector("span")!;
      try {
        const page = await doc.pdf.getPage(index + 1);
        if (!active) break;
        const {width, height} = doc.viewports[index];
        const viewport = page.getViewport({scale: 240 / Math.max(width, height)});
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const task = page.render({canvas, viewport});
        cancel = () => task.cancel();
        await task.promise;
        if (active) {
          image.replaceChildren(canvas);
          retained.set(control, canvas);
          trim();
        }
      } catch {
        if (active) {
          observer.unobserve(control);
          visible.delete(control);
          image.textContent = "Preview unavailable";
        }
      } finally {
        drawing = undefined;
        cancel = undefined;
      }
    }
    running = false;
  }
  const observer = new IntersectionObserver(entries => {
    if (!active) return;
    for (const entry of entries) {
      const control = entry.target as HTMLButtonElement;
      if (entry.isIntersecting) {
        visible.add(control);
        const canvas = retained.get(control);
        if (canvas) {
          retained.delete(control);
          retained.set(control, canvas);
        } else if (drawing !== control) pending.add(control);
      } else {
        visible.delete(control);
        pending.delete(control);
      }
    }
    trim();
    void render();
  }, {root: list});

  const marks = doc.widgets.map(() => 0);
  for (const item of state?.additions ?? []) marks[item.page]++;
  for (const [i, widgets] of doc.widgets.entries()) {
    const button = document.createElement("button");
    button.value = String(i);
    button.onclick = () => select(i);
    const image = document.createElement("span");
    image.setAttribute("aria-hidden", "true");
    const label = document.createElement("strong");
    label.textContent = "Page " + (i + 1);
    const count = document.createElement("small");
    const reviewed = state ? reviewFields([widgets], state.values) : [];
    const fields = reviewed.length;
    const missing = reviewed.filter(field => field.missing).length;
    const blank = reviewed.filter(field => field.status === "Blank" && !field.missing).length;
    count.hidden = !state;
    count.textContent = [
      fields ? fields + (fields === 1 ? " field" : " fields") : "No fields",
      marks[i] ? marks[i] + (marks[i] === 1 ? " mark" : " marks") : "",
    ].filter(Boolean).join(" · ");
    if (i === current) button.setAttribute("aria-current", "page");
    button.append(image, label, count);
    if (missing || blank) {
      const attention = document.createElement("small");
      attention.className = "page-work";
      attention.textContent = [
        missing ? missing + " required " + (missing === 1 ? "answer" : "answers") + " missing" : "",
        blank ? blank + " optional " + (blank === 1 ? "blank" : "blanks") : "",
      ].filter(Boolean).join(" · ");
      button.append(attention);
    }
    list.append(button);
    observer.observe(button);
  }
  return () => {
    active = false;
    observer.disconnect();
    pending.clear();
    visible.clear();
    retained.clear();
    cancel?.();
    list.replaceChildren();
  };
}
