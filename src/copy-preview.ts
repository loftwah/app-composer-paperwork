import { loadPdf } from "./document.ts";
import { renderSheet, type Sheet } from "./page-copy.ts";

const dialog = document.querySelector<HTMLDialogElement>("#copy-preview")!;
const stage = document.getElementById("copy-stage")!;
const previous = document.querySelector<HTMLButtonElement>("#copy-prev")!;
const next = document.querySelector<HTMLButtonElement>("#copy-next")!;
const zoom = document.querySelector<HTMLButtonElement>("#copy-zoom")!;
const save = document.querySelector<HTMLButtonElement>("#copy-download")!;
const position = document.querySelector<HTMLSelectElement>("#copy-position")!;

export function previewCopy(
  bytes: Uint8Array,
  pages: Sheet[],
  filename: string,
  download: () => void,
  all: Sheet[],
) {
  const task = loadPdf(bytes.slice());
  let index = 0,
    version = 0;
  const enlarged = () => zoom.getAttribute("aria-pressed") === "true";
  function setZoom(value: boolean) {
    zoom.setAttribute("aria-pressed", String(value));
    stage.classList.toggle("enlarged", value);
    stage.scrollTo(0, 0);
  }
  let rendering = Promise.resolve();
  function navigate(i: number) {
    if (i < 0 || i >= pages.length) return;
    index = i;
    position.value = String(i);
    previous.disabled = i === 0;
    next.disabled = i === pages.length - 1;
    setZoom(false);
    const token = ++version;
    save.disabled = zoom.disabled = true;
    stage.textContent = "Rendering page…";
    rendering = rendering.then(() => {
      if (token === version) return render(token);
    });
  }
  async function render(token: number) {
    try {
      const pdf = await task.promise;
      if (token !== version) return;
      const { canvas } = await renderSheet(
        {
          id: Symbol(),
          source: { bytes, name: filename, pdf },
          index,
          turn: 0,
          masks: [],
        },
        3000,
        3,
      );
      if (token !== version) return;
      canvas.setAttribute("aria-label", "Preview of page " + (index + 1));
      stage.replaceChildren(canvas);
      save.disabled = zoom.disabled = false;
    } catch {
      if (token === version)
        stage.textContent =
          "Couldn’t show this page. Go back and try a smaller range.";
    }
  }
  document.getElementById("copy-info")!.textContent =
    filename + " · " + Math.ceil(bytes.length / 1024).toLocaleString() + " KB";
  const warning = document.getElementById("copy-warning")!;
  const marked = all.filter((s) => s.masks.length);
  const twins = pages.flatMap((page, i) =>
    !page.masks.length &&
    marked.some((s) => s.source === page.source && s.index === page.index)
      ? [i + 1]
      : [],
  );
  warning.textContent = twins.length
    ? "Uncovered duplicates on output pages " +
      twins.join(", ") +
      ". Check these before sharing."
    : marked.length && !pages.some((s) => s.masks.length)
      ? "Your range leaves out all redacted pages. This download contains no redactions."
      : marked.length
        ? "Check every page for details you meant to cover. Only this copy includes the redactions."
        : "";
  warning.hidden = !warning.textContent;
  position.replaceChildren(
    ...pages.map(
      (_, i) => new Option(`Page ${i + 1} of ${pages.length}`, String(i)),
    ),
  );
  position.onchange = () => navigate(Number(position.value));
  previous.onclick = () => navigate(index - 1);
  next.onclick = () => navigate(index + 1);
  zoom.onclick = () => setZoom(!enlarged());
  dialog.onkeydown = (e) => {
    if (e.target === position || enlarged()) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      navigate(index + (e.key === "ArrowRight" ? 1 : -1));
    }
  };
  document.getElementById("copy-back")!.onclick = () => dialog.close();
  save.onclick = () => {
    download();
    dialog.close();
  };
  dialog.onclose = () => {
    version++;
    void task.destroy().catch(() => {});
    stage.replaceChildren();
    document.getElementById("copy-info")!.textContent = "";
    previous.onclick = next.onclick = save.onclick = zoom.onclick = null;
    position.onchange = dialog.onkeydown = dialog.onclose = null;
  };
  dialog.showModal();
  navigate(0);
}
