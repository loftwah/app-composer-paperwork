import { readDocument, readOriginal } from "./reader.ts";
import { TextLayer } from "pdfjs-dist";
import { organise, unsavedPages } from "./organiser.ts";
import { findDialog } from "./find.ts";
import { pagePicker } from "./page-picker.ts";
import { fillForm } from "./fill-form.ts";
import { signaturePad } from "./signature-pad.ts";
import { blankFields, isAnswered, openingHint, reviewFields } from "./blank-fields.ts";
import { validateConfiguration } from "./config.ts";
import { exportDocument } from "./export.ts";
import { lines } from "./text.ts";
import { PROPERTY_KEYS, type MetadataEdit } from "./metadata.ts";
import "./style.css";
import {
  loadPdf,
  ReadOnlyPDF,
  openDocument,
  clone,
  LIMITS,
  type Addition,
  type Snapshot,
  type Widget,
  type FieldValue,
  type OpenDocument,
  type Point,
} from "./document";
import {
  penPath,
  centeredBox,
  circleDragBox,
  circleRadius,
  clampBox,
  defaultCirclePlacement,
  hitBounds,
  imagePlacement,
  inkVisualBounds,
  resizeBox,
  textPlacement,
  tickPlacement,
  tickPoints,
  tickVisualBounds,
  visualBounds,
  type Rect,
} from "./geometry.ts";
const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const button = (id: string) => $<HTMLButtonElement>(id);
const svgNS = "http://www.w3.org/2000/svg";
let doc: OpenDocument | undefined,
  state: Snapshot = { additions: [], values: {} },
  history: Snapshot[] = [],
  future: Snapshot[] = [];
let pageIndex = 0,
  zoom = 1,
  zoomMode: "fit" | "manual" = "fit",
  tool = "select",
  selected = "",
  dirty = false,
  busy = false,
  opening = false,
  failed = false,
  printReady = false,
  renderGeneration = 0;
type SignatureStamp = {
  id: string;
  name: string;
  image: string;
  ratio: number;
  bytes: number;
  reuseDrawing?: boolean;
};
let signatures: SignatureStamp[] = [],
  selectedSignature = "",
  signatureScale = 0.7,
  reuseSignature = false,
  signaturePickerOpen = false,
  signatureSequence = 0,
  signatureRead = 0,
  previewPoint: Point | undefined;
const chosenSignature = () => signatures.find((s) => s.id === selectedSignature);
let lastSaved = "",
  outputUrl = "",
  pendingOpen: (() => void) | undefined;
let fieldStart: Snapshot | undefined;
let focusedField = "";
let statusTimer: ReturnType<typeof setTimeout> | undefined;
type StatusOptions = {
  persistent?: boolean;
  action?: { label: string; href: string };
};
function status(text: string, error = false, options: StatusOptions = {}) {
  const node = $("status");
  node.replaceChildren(document.createTextNode(text));
  if (options.action) {
    const link = document.createElement("a");
    link.href = options.action.href;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = options.action.label;
    link.className = "status-action";
    link.id = "print-fallback";
    node.append(" ", link);
  }
  node.classList.toggle("error", error);
  node.dataset.tone = error ? "error" : options.persistent ? "info" : "success";
  node.dataset.visible = "true";
  if (error) {
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.className = "status-dismiss";
    dismiss.textContent = "Dismiss";
    dismiss.onclick = () => {
      node.textContent = "";
      node.dataset.tone = "";
      node.dataset.visible = "false";
    };
    node.append(" ", dismiss);
  }
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = undefined;
  if (!error && !options.persistent)
    statusTimer = setTimeout(() => {
      if (node.dataset.tone === "success") node.dataset.visible = "false";
    }, 8000);
}
const headerActions = document.querySelector<HTMLElement>(".header-actions")!;
const documentMenu = $("document-menu");
const propertiesDialog = $<HTMLDialogElement>("properties-dialog");
let clearOtherProperties = false;
let propertiesDocument: OpenDocument | undefined;
const compactActions = $("compact-actions");
const compactQuery = matchMedia("(max-width: 700px)");
const movableActions = [
  button("print"),
  document.querySelector<HTMLButtonElement>("[data-open-apps]")!,
  button("theme"),
];
let appsOpenedFromMenu = false;
const themeLabel = document.createElement("span");
themeLabel.className = "menu-control-label";
themeLabel.textContent = "Dark theme";
button("theme").append(themeLabel);
function syncActionPlacement() {
  for (const action of movableActions) {
    const parent = doc && compactQuery.matches ? compactActions : headerActions;
    if (action.parentElement === parent) continue;
    if (parent === compactActions) parent.append(action);
    else parent.insertBefore(action, button("more-actions"));
  }
}
compactQuery.addEventListener("change", syncActionPlacement);
for (const action of movableActions)
  action.addEventListener(
    "click",
    () => {
      if (!documentMenu.matches(":popover-open")) return;
      if (action.hasAttribute("data-open-apps") && compactQuery.matches)
        appsOpenedFromMenu = true;
      documentMenu.hidePopover();
    },
    { capture: true },
  );
$("app-navigation").addEventListener("close", () => {
  if (appsOpenedFromMenu) {
    appsOpenedFromMenu = false;
    button("more-actions").focus({ preventScroll: true });
  }
});
button("clear-field").addEventListener(
  "click",
  () => documentMenu.hidePopover(),
  { capture: true },
);
function syncChrome(refreshBlanks = true) {
  document.body.classList.toggle("has-document", !!doc);
  syncActionPlacement();
  for (const id of ["open", "start-open", "sample", "import-help-sample"])
    button(id).disabled = busy;
  button("save").disabled = button("print").disabled = !doc || busy;
  button("download-original").hidden = !doc;
  button("download-original").disabled = !doc || busy;
  const completed = $<HTMLAnchorElement>("open-completed");
  completed.hidden = !outputUrl || busy;
  if (completed.hidden) completed.removeAttribute("href");
  else completed.href = outputUrl;
  button("start-pages").disabled = busy;
  button("read").disabled = button("organise").disabled = button("quick-find").disabled = !doc || busy;
  button("find").disabled = button("page-png").disabled = !doc || busy;
  button("properties").disabled = !doc || busy;
  button("browse-pages").hidden = button("review-pages").hidden = !doc || doc.viewports.length < 2;
  button("browse-pages").disabled = busy;
  if (refreshBlanks) updateBlankFields();
  // Keep the pressed text node intact while a field blurs between down and up.
  // WebKit can otherwise drop the click that starts the download.
  const saveLabel = busy && !opening && doc ? "Preparing…" : "Save PDF";
  if (button("save").textContent !== saveLabel)
    button("save").textContent = saveLabel;
  const kind = busy
    ? "preparing"
    : failed
      ? "failed"
      : printReady
        ? "print"
        : dirty
          ? "changed"
          : lastSaved
            ? "download-started"
            : "ready";
  const label = busy
    ? (opening ? "Opening PDF…" : "Creating PDF…")
    : failed
      ? "Couldn’t finish — edits safe"
      : printReady
        ? "PDF ready to print"
        : dirty
          ? "Changes not downloaded"
          : lastSaved
            ? "Download started"
            : "Ready";
  const indicator = $("document-state");
  indicator.dataset.state = kind;
  const text = indicator.querySelector("span")!;
  if (text.textContent !== label) text.textContent = label;
  indicator.title =
    kind === "changed"
      ? "Your changes are still in this tab. Save PDF to download a copy."
      : kind === "download-started"
        ? "Check your browser’s downloads. Later changes need another download."
        : kind === "print"
          ? "The completed PDF is prepared. A print dialog may still need your confirmation."
          : kind === "failed"
            ? "Your edits are still in this tab. Read the message below, then retry or save."
            : "";
}
const toolNames: Record<string, string> = {
  copy: "Copy text",
  select: "Select",
  pen: "Pen",
  highlight: "Highlighter",
  eraser: "Eraser",
  text: "Text",
  tick: "Tick",
  circle: "Circle",
  image: "Signature stamp",
};
function syncToolChrome() {
  $("page").dataset.tool = tool;
  $("context-bar").hidden = false;
  $("active-tool").textContent = toolNames[tool] || "Select";
  for (const el of document.querySelectorAll<HTMLButtonElement>("[data-tool]"))
    if (el.tagName === "BUTTON")
      el.setAttribute("aria-pressed", String(el.dataset.tool === tool));
  $("tool-hint").textContent =
    tool === "image" && (chosenSignature()?.reuseDrawing ?? reuseSignature)
      ? "Click the page to stamp again. Drag a placed signature to adjust it."
      : hints[tool] || hints.select;
  const stamp = chosenSignature(),
    thumb = $<HTMLImageElement>("signature-button-thumb"),
    icon = document.querySelector<SVGElement>("#signature .signature-icon"),
    signatureButton = button("signature");
  signatureButton.classList.toggle("has-stamp", !!stamp);
  signatureButton.setAttribute("aria-pressed", String(tool === "image"));
  thumb.hidden = !stamp;
  if (stamp) thumb.src = stamp.image;
  else thumb.removeAttribute("src");
  icon?.toggleAttribute("hidden", !!stamp);
  signatureButton.title = stamp
    ? `${stamp.name} selected. Choose or change signature (S)`
    : "Choose or add a signature stamp (S)";
  signatureButton.setAttribute(
    "aria-label",
    stamp
      ? `Signature — ${stamp.name}. Choose or change stamp (S)`
      : "Choose or add a signature stamp (S)",
  );
}
function hasUnexportedEdits() {
  return (
    !!doc &&
    JSON.stringify(state) !== (lastSaved || JSON.stringify(doc.initial))
  );
}
function remember(snapshot = state) {
  history.push(clone(snapshot));
  if (history.length > 45) history.shift();
  future = [];
  dirty = true;
  revokeOutput();
  updateHistory();
}
function updateHistory() {
  updateBlankFields();
  updateUndoRedo();
}
function updateUndoRedo() {
  const pendingField = !!fieldStart && dirty;
  for (const id of ["undo", "undo-mobile"]) {
    const el = document.getElementById(id) as HTMLButtonElement | null;
    if (el) el.disabled = !history.length && !pendingField;
  }
  for (const id of ["redo", "redo-mobile"]) {
    const el = document.getElementById(id) as HTMLButtonElement | null;
    if (el) el.disabled = !future.length || pendingField;
  }
}
function settleField() {
  if (!fieldStart) return;
  if (fieldStart && JSON.stringify(fieldStart) !== JSON.stringify(state))
    remember(fieldStart);
  fieldStart = undefined;
  dirty = hasUnexportedEdits();
  syncChrome();
  updateHistory();
}
function showPropertyDetails() {
  if (!doc) return;
  const details = $("property-details");
  details.replaceChildren();
  const rows = clearOtherProperties
    ? []
    : doc.metadata.details.filter(
        (row) => !state.metadata || !row.name.startsWith("XMP "),
      );
  for (const row of rows.slice(0, 100)) {
    const term = document.createElement("dt"),
      value = document.createElement("dd");
    term.textContent = row.name;
    value.textContent =
      row.value.length > 1024 ? row.value.slice(0, 1024) + "…" : row.value;
    details.append(term, value);
  }
  if (!rows.length) {
    const value = document.createElement("dd");
    value.textContent = clearOtherProperties
      ? "These properties will be cleared."
      : "No additional document properties.";
    details.append(value);
  }
  if (rows.length > 100) {
    const value = document.createElement("dd");
    value.textContent = `${rows.length - 100} additional properties. Clear properties removes these too.`;
    details.append(value);
  }
  $("property-xmp").textContent =
    doc.metadata.xmp && !state.metadata && !clearOtherProperties
      ? "Embedded XMP packet present. Applying changes removes it."
      : "No embedded XMP packet in the next export.";
}
function sizePropertyInput(input: HTMLTextAreaElement) {
  input.style.height = "auto";
  input.style.height = `${Math.min(132, Math.max(44, input.scrollHeight + 2))}px`;
}
for (const key of Object.keys(PROPERTY_KEYS)) {
  const input = $<HTMLTextAreaElement>(`property-${key}`);
  input.addEventListener("input", () => sizePropertyInput(input));
}
button("download-original").onclick = () => {
  if (!doc || busy) return;
  const sourceUrl = URL.createObjectURL(
    new Blob([doc.bytes as BlobPart], { type: "application/pdf" }),
  );
  const link = document.createElement("a");
  link.href = sourceUrl;
  link.download = doc.name;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(sourceUrl), 1_000);
  }
  documentMenu.hidePopover();
  button("more-actions").focus({ preventScroll: true });
  status("Original PDF download started. It includes anything already in the source.");
};
button("properties").onclick = () => {
  if (!doc || busy) return;
  settleField();
  documentMenu.hidePopover();
  const properties = state.metadata || doc.metadata.properties;
  clearOtherProperties = state.metadata?.clearOther ?? false;
  for (const key of Object.keys(
    PROPERTY_KEYS,
  ) as (keyof typeof PROPERTY_KEYS)[])
    $<HTMLTextAreaElement>(`property-${key}`).value = properties[key];
  $("properties-feedback").textContent = "";
  showPropertyDetails();
  propertiesDocument = doc;
  propertiesDialog.showModal();
  for (const key of Object.keys(PROPERTY_KEYS))
    sizePropertyInput($<HTMLTextAreaElement>(`property-${key}`));
};
button("clear-properties").onclick = () => {
  for (const key of Object.keys(PROPERTY_KEYS))
    $<HTMLTextAreaElement>(`property-${key}`).value = "";
  clearOtherProperties = true;
  showPropertyDetails();
  $("properties-feedback").textContent =
    "Creator, producer, dates and custom properties will also be cleared. Apply to confirm; Cancel keeps them. Page content and attachments stay unchanged.";
  for (const key of Object.keys(PROPERTY_KEYS))
    sizePropertyInput($<HTMLTextAreaElement>(`property-${key}`));
};
button("cancel-properties").onclick = () => propertiesDialog.close();
propertiesDialog.addEventListener("close", () => {
  propertiesDocument = undefined;
  button("more-actions").focus({ preventScroll: true });
});
$("properties-form").onsubmit = (event) => {
  event.preventDefault();
  if (!doc || doc !== propertiesDocument) {
    $("properties-feedback").textContent =
      "The document changed. Close properties and reopen them for the current file.";
    return;
  }
  const next = { clearOther: clearOtherProperties } as MetadataEdit;
  for (const key of Object.keys(
    PROPERTY_KEYS,
  ) as (keyof typeof PROPERTY_KEYS)[])
    next[key] = $<HTMLTextAreaElement>(`property-${key}`).value;
  const original = { ...doc.metadata.properties, clearOther: false };
  const unchanged =
    !next.clearOther &&
    Object.keys(PROPERTY_KEYS).every(
      (key) =>
        next[key as keyof typeof PROPERTY_KEYS] ===
        original[key as keyof typeof PROPERTY_KEYS],
    );
  const metadata = unchanged ? undefined : next;
  if (JSON.stringify(metadata) !== JSON.stringify(state.metadata)) {
    remember();
    if (metadata) state.metadata = metadata;
    else delete state.metadata;
    dirty = hasUnexportedEdits();
    syncChrome();
    updateHistory();
    status(
      "Document properties updated. Save PDF to include them. Undo restores the previous properties.",
    );
  }
  propertiesDialog.close();
};
// A sample may still be downloading when someone opens their own file.
// Invalidate it at picker launch, before a new document starts rendering.
let openRevision = 0;
const replaceDialog = $<HTMLDialogElement>("replace-dialog");
function requestOpen(action: () => void) {
  if (reviewDialog.open) return;
  if (propertiesDialog.open) {
    $("properties-feedback").textContent =
      "Apply or cancel document properties before opening another PDF.";
    return;
  }
  settleField();
  if (dirty) {
    pendingOpen = action;
    replaceDialog.showModal();
  } else action();
}
replaceDialog.oncancel = () => {
  pendingOpen = undefined;
};
button("cancel-replace").onclick = () => {
  pendingOpen = undefined;
  replaceDialog.close();
};
button("confirm-replace").onclick = () => {
  const action = pendingOpen;
  pendingOpen = undefined;
  replaceDialog.close();
  action?.();
};
for (const id of ["open", "start-open"])
  button(id).onclick = () =>
    requestOpen(() => {
      openRevision++;
      $<HTMLInputElement>("pdf-file").click();
    });
const openSample = () =>
  requestOpen(() => {
    void loadSample();
  });
button("sample").onclick = openSample;
button("import-help-sample").onclick = openSample;
$<HTMLInputElement>("pdf-file").onchange = async (event) => {
  const input = event.target as HTMLInputElement,
    file = input.files?.[0];
  if (file) await loadFile(file);
  input.value = "";
};
const samples = {
  completed: { path: "/examples/garden-completed.pdf", name: "Garden example.pdf" },
  garden: { path: "/examples/garden-form.pdf", name: "Garden form.pdf" },
  lab: { path: "/examples/paperwork-lab.pdf", name: "Paperwork Lab.pdf" },
  workshop: { path: "/examples/moss-workshop-ballot.pdf", name: "Moss workshop ballot.pdf" },
} as const;
// A replacement was authorised for the current edits only. A slow file read
// or first-page render must never discard changes made in the meantime.
function replacementGuard() {
  const source = doc;
  const edits = JSON.stringify(state);
  return () => {
    if (doc === source && JSON.stringify(state) === edits) return true;
    showOpenError("Your PDF changed while the next file was opening. Save your edits, then open the file again.");
    return false;
  };
}
async function loadSample(sample: keyof typeof samples = "garden") {
  const revision = ++openRevision;
  const stillCurrent = replacementGuard();
  const { path, name } = samples[sample];
  try {
    const response = await fetch(path);
    if (!response.ok) throw new Error("Sample unavailable.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (revision === openRevision) await load(bytes, name, stillCurrent);
  } catch {
    if (revision === openRevision)
      showOpenError("The sample could not load. Try opening a local PDF.");
  }
}
function showOpenError(message: string) {
  if (!doc) {
    $("import-help-message").textContent = message;
    $("import-help").hidden = false;
  }
  status(message, true);
}
async function loadFile(file: File, stamp?: SignatureStamp) {
  const revision = ++openRevision;
  const stillCurrent = replacementGuard();
  if (file.size > LIMITS.bytes)
    return showOpenError(
      "Choose a PDF smaller than 30 MB. Your current work is still here.",
    );
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    if (revision === openRevision)
      showOpenError("Couldn’t read that PDF. Check that the file is available and open it again.");
    return;
  }
  if (revision === openRevision) await load(bytes, file.name, stillCurrent, stamp);
}
function measureFitZoom(viewport: OpenDocument["viewports"][number]) {
  const editor = $("editor");
  const wasHidden = editor.hidden;
  if (wasHidden) {
    editor.hidden = false;
    editor.inert = true;
  }
  const zoom = Math.min(
    1.5,
    Math.max(
      0.15,
      ($("workspace").clientWidth - (innerWidth < 700 ? 22 : 60)) /
        viewport.width,
    ),
  );
  if (wasHidden) {
    editor.hidden = true;
    editor.inert = false;
  }
  return zoom;
}

async function renderPdfPageToCanvas(
  source: OpenDocument,
  index: number,
  scale: number,
) {
  const viewport = source.viewports[index];
  const pdfPage = await source.pdf.getPage(index + 1);
  const density = Math.min(
    devicePixelRatio || 1,
    2,
    Math.sqrt(
      LIMITS.pixels / (viewport.width * viewport.height * scale * scale),
    ),
  );
  const canvas = document.createElement("canvas");
  const renderViewport = pdfPage.getViewport({ scale: scale * density });
  canvas.width = Math.ceil(renderViewport.width);
  canvas.height = Math.ceil(renderViewport.height);
  await pdfPage.render({
    canvas,
    viewport: renderViewport,
    annotationMode: 2,
  }).promise;
  return canvas;
}

async function load(bytes: Uint8Array, name: string, stillCurrent: () => boolean, stamp?: SignatureStamp) {
  if (busy || !stillCurrent()) return;
  opening = busy = true;
  syncChrome();
  status("Opening your PDF…");
  try {
    const next = await openDocument(bytes, name);
    const candidateZoom = measureFitZoom(next.viewports[0]);

    let canvas: HTMLCanvasElement;
    try {
      canvas = await renderPdfPageToCanvas(next, 0, candidateZoom);
    } catch {
      try {
        await next.pdf.loadingTask.destroy();
      } catch {
        // Dispose only the failed candidate.
      }
      showOpenError(
        doc
          ? "This PDF’s first page couldn’t be displayed. Your current work is still here. Try a different PDF or a new copy."
          : "This PDF’s first page couldn’t be displayed. Try a different PDF or a new copy.",
      );
      return;
    }

    if (!stillCurrent()) {
      await next.pdf.loadingTask.destroy().catch(() => {});
      return;
    }
    // Retire any in-flight page work before adopting the candidate.
    renderGeneration++;
    const old = doc;
    doc = next;
    $<HTMLInputElement>("find-input").value = "";
    $("find-layer").replaceChildren();
    state = clone(next.initial);
    history = [];
    future = [];
    dirty = false;
    failed = false;
    selected = "";
    pageIndex = 0;
    zoom = candidateZoom;
    zoomMode = "fit";
    lastSaved = "";

    revokeOutput();
    hidePreview();
    $("welcome").hidden = true;
    $("import-help").hidden = true;
    $("editor").hidden = false;
    $("filename").textContent = name;
    $("filename").title = name;
    $<HTMLSelectElement>("page-number").replaceChildren(
      ...next.viewports.map((_, i) => new Option(String(i + 1), String(i))),
    );
    $("page-count").textContent = `of ${next.viewports.length}`;
    preparePage(next, 0, candidateZoom);
    displayPage(canvas, 0);
    setTool("select");
    updateHistory();

    if (old) {
      try {
        await old.pdf.loadingTask.destroy();
      } catch {
        // Releasing the previous task must not fail an otherwise successful open.
      }
    }

    if (stamp) {
      const viewport = next.viewports[0];
      const item = signaturePlacement(
        { x: viewport.width * 0.78, y: viewport.height * 0.85 },
        stamp,
      );
      commitSignature(item, stamp, false);
      focusAddition(item);
      status(
        [
          "Signature placed on page 1. Drag it to move it or use the corner handle to resize.",
          next.note,
        ]
          .filter(Boolean)
          .join(" "),
      );
    } else {
      status(
        next.note ||
          openingHint(next.viewports.length, reviewFields(next.widgets, state.values).length),
      );
    }
  } catch (e) {
    if (e instanceof ReadOnlyPDF && !stamp) {
      status("Opening in read-only mode…");
      try {
        $("import-help").hidden = true;
        await readOriginal(bytes, name, e);
        status(doc ? "Your editor is unchanged." : "Choose another PDF to edit or read.");
      } catch (error) {
        showOpenError(error instanceof Error ? error.message : "Couldn’t read this PDF.");
      }
      return;
    }
    const message =
      e instanceof Error
        ? e.message
        : "This PDF could not be opened. Your current work is still here.";
    showOpenError(message);
  } finally {
    opening = busy = false;
    syncChrome();
  }
}
function fit() {
  if (!doc) return;
  zoom = measureFitZoom(doc.viewports[pageIndex]);
}
function preparePage(source: OpenDocument, index: number, scale: number) {
  const viewport = source.viewports[index];
  $("page").style.width = `${viewport.width * scale}px`;
  $("page").style.height = `${viewport.height * scale}px`;
  $("page").setAttribute(
    "aria-label",
    `PDF page ${index + 1} of ${source.viewports.length}`,
  );
  const level = `${Math.round(scale * 100)}%`;
  $("zoom-label").textContent = level;
  $("zoom-label").setAttribute("aria-label", level + " · Reset zoom to 100%");
  $<HTMLSelectElement>("page-number").value = String(index);
  button("previous").disabled = index === 0;
  button("next").disabled = index === source.viewports.length - 1;
}
function displayPage(canvas: HTMLCanvasElement, index: number) {
  canvas.id = "canvas";
  $("canvas").replaceWith(canvas);
  renderFields();
  drawAdditions();
  $("page").inert = false;
  $("page").setAttribute("aria-busy", "false");
  $("page").dataset.rendered = String(index);
  if(tool==="copy") void showOriginalText();
}
async function renderPage() {
  if (!doc) return;
  $("page").setAttribute("aria-busy", "true");
  $("page").inert = true;
  const generation = ++renderGeneration,
    source = doc,
    index = pageIndex,
    scale = zoom;
  preparePage(source, index, scale);
  try {
    const canvas = await renderPdfPageToCanvas(source, index, scale);
    if (generation === renderGeneration) displayPage(canvas, index);
  } catch {
    if (generation === renderGeneration)
      status(
        "This page could not render. Your edits are retained. Try another page or document.",
        true,
      );
  }
}
function readableFieldName(name: string) {
  return name
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim();
}
function updateBlankFields() {
  const control = button("next-blank");
  const queue = doc && tool === "select" && !selected
    ? blankFields(doc.widgets, state.values, pageIndex, focusedField)
    : undefined;
  const fill = button("fill-form");
  fill.hidden = !doc || !queue || !doc.widgets.some(page => page.some(editableField));
  fill.disabled = busy;
  const review = button("review");
  review.hidden = !doc || !queue || (!state.additions.length &&
    !doc.widgets.some(page => page.some(field => field.fieldName && !field.readOnly && Object.hasOwn(state.values, field.fieldName))));
  review.disabled = busy;
  control.hidden = !queue?.available;
  if (queue) {
    const label = `Next blank (${queue.count})`;
    if (control.textContent !== label) control.textContent = label;
    control.disabled = busy || !queue.count;
  }
}
function fieldControl(widget: Widget, value: FieldValue, height?: number) {
  let input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  if (widget.fieldType === "Ch") {
    const select = document.createElement("select");
    select.multiple = !!widget.multiSelect;
    if (!widget.combo) select.size = height === undefined ? 5 : Math.max(2, Math.floor(height / 16));
    const current = Array.isArray(value) ? value : [String(value ?? "")];
    if (widget.combo && !current.length)
      select.add(new Option("Choose…", "", true, true));
    for (const option of widget.options || []) {
      const el = new Option(option.displayValue, option.exportValue);
      el.selected = current.includes(option.exportValue);
      select.add(el);
    }
    input = select;
  } else if (widget.fieldType === "Tx" && widget.multiLine) {
    input = document.createElement("textarea");
    input.value = String(value || "");
    if (widget.maxLen) input.maxLength = widget.maxLen;
  } else {
    const el = document.createElement("input");
    el.type = widget.checkBox
      ? "checkbox"
      : widget.radioButton
        ? "radio"
        : "text";
    if (widget.checkBox) el.checked = !!value;
    else if (widget.radioButton) {
      el.name = widget.fieldName;
      el.value = widget.buttonValue || widget.exportValue || "";
      el.checked = value === el.value;
    } else {
      el.value = String(value || "");
      if (widget.maxLen) el.maxLength = widget.maxLen;
    }
    input = el;
  }
  const fieldLabel =
      widget.alternativeText?.trim() || readableFieldName(widget.fieldName),
    optionLabel = widget.radioButton ? readableFieldName(input.value) : "";
  input.setAttribute(
    "aria-label",
    optionLabel ? `${fieldLabel}, ${optionLabel}` : fieldLabel,
  );
  input.dataset.field = widget.fieldName;
  input.disabled = !!widget.readOnly;
  if (widget.readOnly) input.style.background = "#fff";
  input.required = !!widget.required;
  return input;
}

function renderFields() {
  updateBlankFields();
  const layer = $("fields");
  layer.replaceChildren();
  if (!doc) return;
  const viewport = doc.viewports[pageIndex];
  const groups = new Map<string, ReturnType<typeof fieldControl>[]>();
  for (const widget of doc.widgets[pageIndex]) {
    const [x1, y1] = viewport.convertToViewportPoint(
        widget.rect[0],
        widget.rect[1],
      ),
      [x2, y2] = viewport.convertToViewportPoint(
        widget.rect[2],
        widget.rect[3],
      ),
      left = Math.min(x1, x2),
      top = Math.min(y1, y2),
      width = Math.abs(x2 - x1),
      height = Math.abs(y2 - y1);
    const input = fieldControl(widget, state.values[widget.fieldName], height);
    const rotation =
        (((viewport.rotation + (widget.rotation || 0)) % 360) + 360) % 360,
      turned = rotation % 180 !== 0;
    const w = turned ? height : width,
      h = turned ? width : height;
    const transforms: Record<number, string> = {
      0: "",
      90: `translate(${width}px,0) rotate(90deg)`,
      180: `translate(${width}px,${height}px) rotate(180deg)`,
      270: `translate(0,${height}px) rotate(270deg)`,
    };
    Object.assign(input.style, {
      left: `${left * zoom}px`,
      top: `${top * zoom}px`,
      width: `${w}px`,
      height: `${h}px`,
      fontSize: `${widget.defaultAppearanceData?.fontSize || 12}px`,
      transformOrigin: "0 0",
      transform: `scale(${zoom}) ${transforms[rotation] || ""}`,
    });
    input.onfocus = () => {
      focusedField = widget.fieldName;
      button("clear-field").hidden = !!widget.readOnly;
      button("clear-field-inline").hidden = !!widget.readOnly;
      button("clear-field-inline").dataset.clearField = widget.fieldName;
      if (!fieldStart) fieldStart = clone(state);
      selected = "";
      showSelection();
    };
    const peers = groups.get(widget.fieldName) ?? [];
    peers.push(input);
    groups.set(widget.fieldName, peers);
    input.oninput = () => {
      const previous = state.values[widget.fieldName];
      if (!fieldStart) fieldStart = clone(state);
      if (input instanceof HTMLSelectElement)
        state.values[widget.fieldName] = Array.from(input.selectedOptions).map(
          (o) => o.value,
        );
      else if (widget.checkBox)
        state.values[widget.fieldName] = (input as HTMLInputElement).checked;
      else state.values[widget.fieldName] = input.value;
      dirty = true;
      // Only crossing the blank/answered boundary changes the count.
      // Next blank still computes the destination when the user clicks it.
      const refreshBlanks = previous === undefined ||
        isAnswered(previous) !== isAnswered(state.values[widget.fieldName]);
      revokeOutput(refreshBlanks);
      updateUndoRedo();
      // Multiple widgets may represent one PDF field on the same page.
      // Mirror the shared value without moving focus or recording another edit.
      for (const peer of peers) {
        if (peer === input) continue;
        if (peer instanceof HTMLSelectElement && input instanceof HTMLSelectElement) {
          const selected = new Set(Array.from(input.selectedOptions, (o) => o.value));
          for (const option of peer.options) option.selected = selected.has(option.value);
        } else if (peer instanceof HTMLInputElement && (widget.radioButton || widget.checkBox)) {
          peer.checked = widget.radioButton
            ? peer.value === input.value
            : (input as HTMLInputElement).checked;
        } else peer.value = input.value;
      }
    };
    input.onchange = () => {
      settleField();
    };
    input.onblur = () => {
      settleField();
    };
    layer.append(input);
  }
}
const hints: Record<string, string> = {
  copy: "Drag over text to select it. Choose Select to edit again.",
  select: "Fill a field. Select an addition to move, resize or restyle it.",
  pen: "Draw on the page. Select or Escape exits; two fingers zoom.",
  highlight: "Highlight with translucent ink. Select or Escape exits.",
  eraser:
    "Drag across your ink to erase it. Original PDF content stays intact.",
  text: "Click the page to add text. Done keeps Text active for the next one.",
  tick: "Click or press-drag-release to place a tick. Tick stays active.",
  circle:
    "Drag a clean circle, or click for a default ring. Circle stays active.",
  image:
    "Click or press-drag-release to place the signature once.",
};
let textLayer: TextLayer | undefined;
let textVersion = 0;
function clearOriginalText() {
  textVersion++;
  textLayer?.cancel();
  textLayer = undefined;
  $("original-text").replaceChildren();
  $("original-text").hidden = true;
}
async function showOriginalText() {
  clearOriginalText();
  if (!doc) return;
  const version = textVersion;
  try {
    const page = await doc.pdf.getPage(pageIndex + 1);
    if (version !== textVersion) return;
    const viewport = page.getViewport({ scale: zoom });
    const container = document.createElement("div");
    container.style.setProperty(
      "--total-scale-factor",
      String(zoom * viewport.userUnit),
    );
    $("original-text").hidden = false;
    $("original-text").append(container);
    const layer = (textLayer = new TextLayer({
      container,
      viewport,
      textContentSource: page.streamTextContent(),
    }));
    await layer.render();
    if (version === textVersion && !container.textContent?.trim())
      status("This page has no selectable text.");
  } catch {
    if (version === textVersion)
      status(
        "Couldn’t select text on this page. Try Find → Read page as text.",
        true,
      );
  }
}
button("copy-text").onclick = () => {
  documentMenu.hidePopover();
  setTool(tool === "copy" ? "select" : "copy");
};
function setTool(value: string) {
  clearOriginalText();
  button("copy-text").setAttribute("aria-pressed", String(value === "copy"));
  if (value === "copy") void showOriginalText();
  finishText();
  focusedField = "";
  button("clear-field").hidden = true;
  button("clear-field-inline").hidden = true;
  settleField();
  hidePreview();
  tool = value;
  if (value !== "select") selected = "";
  if (value !== "image") closeSignaturePicker();
  showSelection();
  syncToolChrome();
  drawAdditions();
}
for (const el of document.querySelectorAll<HTMLButtonElement>(
  "button[data-tool]",
))
  el.onclick = () => setTool(el.dataset.tool!);
function el<K extends keyof SVGElementTagNameMap>(
  name: K,
  attributes: Record<string, string | number> = {},
) {
  const node = document.createElementNS(svgNS, name);
  for (const [key, value] of Object.entries(attributes))
    node.setAttribute(key, String(value));
  return node;
}
function itemRows(item: Addition): string[] {
  return item.kind === "text" && doc
    ? lines(item.text || "", item.w, item.size, doc.font)
    : [];
}
function itemBounds(item: Addition): Rect {
  return visualBounds(
    item,
    item.kind === "text" ? itemRows(item) : undefined,
    (text, size) => (doc ? doc.font.widthOfTextAtSize(text, size) : text.length * size * 0.5),
  );
}
// PDF readers paint form widgets above page content. Keep placement editable
// and warn on a possible overlap instead of moving the mark or flattening fields.
const overlapMessage =
  "A form field may cover this mark in the saved PDF. Use Select to move the mark or fill the field.";
function checkFieldOverlap(item?: Addition) {
  const message = $("status");
  if (!doc || !item || item.kind === "ink" || message.dataset.tone === "error") return;
  if (coveredField(item)) status(overlapMessage);
  else if (message.textContent === overlapMessage) message.dataset.visible = "false";
}
function coveredField(item: Addition, margin = 0) {
  if (!doc || item.kind === "ink") return;
  const box = itemBounds(item);
  const viewport = doc.viewports[item.page];
  return doc.widgets[item.page].find(({ rect }) => {
    const [x, y] = viewport.convertToViewportPoint(rect[0], rect[1]);
    const [right, bottom] = viewport.convertToViewportPoint(rect[2], rect[3]);
    return box.x - margin < Math.max(x, right) && box.x + box.w + margin > Math.min(x, right) &&
      box.y - margin < Math.max(y, bottom) && box.y + box.h + margin > Math.min(y, bottom);
  });
}
function textHeight(item: Addition): number {
  return doc
    ? Math.max(
        item.size * 1.25,
        lines(item.text || "", item.w, item.size, doc.font).length *
          item.size *
          1.25,
      )
    : Math.max(item.size * 1.25, 18);
}
function inkPoints(item: Addition) {
  return (item.points ?? []).map(({ x, y }) => `${x},${y}`).join(" ");
}
function drawAdditions(draft?: Addition) {
  if (!doc) return;
  const svg = $<HTMLElement>("additions") as unknown as SVGSVGElement,
    viewport = doc.viewports[pageIndex];
  // During a stroke only its geometry changes. A full redraw removes the
  // draft, so the next move will rebuild it with the current page and zoom.
  const active = svg.lastElementChild;
  if (draft?.kind === "ink" && draft.page === pageIndex &&
      active?.getAttribute("data-object") === draft.id) {
    const points = inkPoints(draft);
    for (const line of active.querySelectorAll("polyline"))
      line.setAttribute("points", points);
    drawPreview();
    return;
  }
  svg.setAttribute("viewBox", `0 0 ${viewport.width} ${viewport.height}`);
  svg.replaceChildren();
  for (const item of [...state.additions, ...(draft ? [draft] : [])].filter(
    (a) => a.page === pageIndex,
  )) {
    const kindName =
      item.kind === "image"
        ? "Signature"
        : item.kind === "circle"
          ? "Circle"
          : item.kind[0].toUpperCase() + item.kind.slice(1);
    const group = el("g", {
      "data-object": item.id,
      "data-kind": item.kind,
      tabindex:
        tool === "select" || (tool === "image" && item.kind === "image") ? 0 : -1,
      role: "button",
      "aria-label": `${kindName} addition. Arrow keys move; Delete removes.`,
    });
    if (item.kind === "ink") {
      const points = inkPoints(item);
      group.append(
        el("polyline", {
          points,
          stroke: item.color,
          "stroke-width": item.size,
          "stroke-opacity": item.opacity ?? 1,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          fill: "none",
        }),
        el("polyline", {
          points,
          stroke: "transparent",
          "stroke-width": Math.max(item.size, 28 / zoom),
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          fill: "none",
        }),
      );
    }
    if (item.kind === "image")
      group.append(
        el("image", {
          href: item.image || "",
          x: item.x,
          y: item.y,
          width: item.w,
          height: item.h,
          preserveAspectRatio: "none",
        }),
      );
    if (item.kind === "text" && item.text) {
      const text = el("text", { fill: item.color, "font-size": item.size });
      itemRows(item).forEach((line, i) => {
        const span = el("tspan", {
          x: item.x,
          y: item.y + item.size + i * item.size * 1.25,
        });
        span.textContent = line;
        text.append(span);
      });
      group.append(text);
    }
    if (item.kind === "tick") {
      group.append(
        el("polyline", {
          points: tickPoints(item)
            .map((point) => `${point.x},${point.y}`)
            .join(" "),
          stroke: item.color,
          "stroke-width": item.size,
          fill: "none",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        }),
      );
    }
    if (item.kind === "circle") {
      group.append(
        el("circle", {
          cx: item.x + item.w / 2,
          cy: item.y + item.h / 2,
          r: circleRadius(item),
          fill: "none",
          stroke: item.color,
          "stroke-width": item.size,
        }),
      );
    }
    // The visible outline is tight. Picking uses a separate, generous box.
    if (item.kind !== "ink") {
      const hit = hitBounds(itemBounds(item), 44 / zoom, 5 / zoom);
      group.append(
        el("rect", {
          x: hit.x,
          y: hit.y,
          width: hit.w,
          height: hit.h,
          fill: "transparent",
          stroke: "none",
        }),
      );
    }
    group.onpointerdown = (e) => beginMove(e, item);
    group.onkeydown = (e) => objectKey(e, item);
    group.ondblclick = (e) => {
      if (tool !== "select" || item.kind !== "text") return;
      e.preventDefault();
      selected = item.id;
      showSelection();
      drawAdditions();
      $<HTMLTextAreaElement>("text-content").focus();
    };
    svg.append(group);
    if (selected === item.id) {
      const b = itemBounds(item),
        pad = 4 / zoom,
        handleSize = 12 / zoom,
        hitSize = 44 / zoom,
        handle = el("g", {
          class: "handle",
          role: "button",
          tabindex: 0,
          "aria-label": "Resize selected addition. Use plus and minus keys.",
        });
      svg.append(
        el("rect", {
          class: "selection-outline",
          "data-page-space": JSON.stringify(b),
          x: b.x - pad,
          y: b.y - pad,
          width: b.w + pad * 2,
          height: b.h + pad * 2,
          fill: "none",
          stroke: "#c74400",
          "stroke-width": 1 / zoom,
          "stroke-dasharray": `${4 / zoom}`,
        }),
      );
      handle.append(
        el("rect", {
          x: b.x + b.w - hitSize / 2,
          y: b.y + b.h - hitSize / 2,
          width: hitSize,
          height: hitSize,
          fill: "transparent",
          stroke: "none",
        }),
        el("rect", {
          x: b.x + b.w - handleSize / 2,
          y: b.y + b.h - handleSize / 2,
          width: handleSize,
          height: handleSize,
          rx: 2 / zoom,
        }),
      );
      handle.onpointerdown = (e) => beginMove(e, item, true);
      handle.onkeydown = (e) => objectKey(e, item);
      if (item.kind !== "text") svg.append(handle);
    }
  }
  drawPreview();
}
function showSelection() {
  const item = state.additions.find((a) => a.id === selected),
    styleable =
      !!item &&
      item.kind !== "image" &&
      item.kind !== "text",
    textColor = item?.kind === "text";
  updateBlankFields();
  $("context-bar").dataset.selection = item?.kind || "";
  $("pen-shape").hidden = tool!=="pen" || !!item;
  $("highlight-copy").hidden = $("exit-copy").hidden = tool!=="copy";
  $("color-label").hidden = !(
    ["pen", "highlight", "tick", "circle"].includes(tool) ||
    styleable ||
    textColor
  );
  $("size-label").hidden = !(
    ["pen", "highlight", "tick", "circle"].includes(tool) || styleable
  );
  button("delete").hidden = !item;
  $("text-options").hidden = item?.kind !== "text";
  $("selection-hint").hidden = !item;
  if (item) {
    $<HTMLSelectElement>("color").value = item.color;
    if (item.kind !== "text")
      $<HTMLSelectElement>("size").value = String(item.size);
    $("selection-hint").textContent =
      item.kind === "text"
        ? "Type below. Wrap width controls line breaks; the outline follows the words. Delete removes it."
        : item.kind === "image"
          ? "Drag to move or resize at the corner."
          : "Drag to move. Corner handle resizes. Delete removes it.";
  }
  if (item?.kind === "text") {
    $<HTMLTextAreaElement>("text-content").value = item.text || "";
    $<HTMLInputElement>("text-size").value = String(item.size);
    $<HTMLInputElement>("text-width").value = String(Math.round(item.w));
  }
  syncToolChrome();
}
function newItem(kind: Addition["kind"]): Addition {
  return {
    id: crypto.randomUUID(),
    page: pageIndex,
    kind,
    x: 0,
    y: 0,
    w: 25,
    h: 25,
    color: $<HTMLSelectElement>("color").value,
    size: kind === "text" ? 14 : Number($<HTMLSelectElement>("size").value),
  };
}
function signaturePlacement(point: Point, stamp: SignatureStamp): Addition {
  const viewport = doc!.viewports[pageIndex];
  return {
    ...newItem("image"),
    ...imagePlacement(
      point,
      stamp.ratio,
      viewport.width,
      viewport.height,
      signatureScale,
    ),
    image: stamp.image,
  };
}
function commitSignature(
  item: Addition,
  stamp: SignatureStamp,
  keepStamping: boolean,
) {
  remember();
  state.additions.push(item);
  if (!(stamp.reuseDrawing ?? reuseSignature)) {
    signatures = signatures.filter((entry) => entry.id !== stamp.id);
    if (selectedSignature === stamp.id) selectedSignature = "";
    renderSignaturePicker();
  }
  if (!keepStamping) tool = "select";
  selected = item.id;
  showSelection();
  drawAdditions();
  checkFieldOverlap(item);
}
function focusAddition(item: Addition) {
  document
    .querySelector<SVGGElement>(`[data-object="${item.id}"]`)
    ?.focus();
}
function placementFor(kind: Addition["kind"], point: Point): Addition | null {
  if (!doc) return null;
  if (kind === "image") {
    const stamp = chosenSignature();
    return stamp ? signaturePlacement(point, stamp) : null;
  }
  const viewport = doc.viewports[pageIndex],
    item = newItem(kind);
  if (kind === "tick") {
    const box = tickPlacement(point, viewport.width, viewport.height);
    Object.assign(item, box);
  } else if (kind === "circle") {
    Object.assign(
      item,
      defaultCirclePlacement(point, viewport.width, viewport.height),
    );
  } else if (kind === "text") {
    Object.assign(
      item,
      textPlacement(point, viewport.width, viewport.height, item.size),
    );
    item.text = "";
  }
  return item;
}
function place(point: Point, circle?: Rect) {
  if (!doc || state.additions.length >= LIMITS.objects)
    return status(
      "This document has reached the limit of 3,000 additions. Save a completed copy before continuing.",
      true,
    );
  const kind = tool === "image" || tool === "tick" || tool === "circle" ? tool : "text";
  if (kind === "image") {
    const stamp = chosenSignature();
    if (!stamp) return openSignaturePicker();
    hidePreview();
    const item = signaturePlacement(point, stamp);
    const repeat = stamp.reuseDrawing ?? reuseSignature;
    commitSignature(item, stamp, repeat);
    if (!repeat) focusAddition(item);
    return;
  }
  const item = placementFor(kind, point);
  if (!item) return;
  if (kind === "circle" && circle) Object.assign(item, circle);
  hidePreview();
  if (kind === "text") {
    const before = clone(state);
    state.additions.push(item);
    textDraft = { before, id: item.id };
    selected = item.id;
    showSelection();
    drawAdditions();
    $<HTMLTextAreaElement>("text-content").focus();
    return;
  }
  remember();
  state.additions.push(item);
  selected = "";
  showSelection();
  drawAdditions();
  checkFieldOverlap(item);
}
let textStart: Snapshot | undefined,
  textDraft: { before: Snapshot; id: string } | undefined;
function updateTextItem(item: Addition) {
  item.h = textHeight(item);
  if (doc) {
    const viewport = doc.viewports[pageIndex];
    if (item.w > viewport.width - item.x) item.w = viewport.width - item.x;
    if (item.h > viewport.height - item.y) item.h = viewport.height - item.y;
  }
}
function finishText() {
  const item = textDraft
    ? state.additions.find((a) => a.id === textDraft!.id)
    : state.additions.find((a) => a.id === selected);
  if (textDraft) {
    if (!item || !(item.text || "").trim()) {
      if (item) state.additions = state.additions.filter((a) => a !== item);
      if (selected === textDraft.id) selected = "";
      textDraft = undefined;
      textStart = undefined;
      dirty = hasUnexportedEdits();
      syncChrome();
      updateHistory();
      showSelection();
      drawAdditions();
      return;
    }
    const before = textDraft.before;
    textDraft = undefined;
    textStart = undefined;
    remember(before);
    updateTextItem(item);
  } else if (textStart) {
    if (JSON.stringify(textStart) !== JSON.stringify(state))
      remember(textStart);
    textStart = undefined;
    if (item?.kind === "text") updateTextItem(item);
  }
  selected = "";
  showSelection();
  drawAdditions();
  if (item?.kind === "text") checkFieldOverlap(item);
}
$<HTMLTextAreaElement>("text-content").onfocus = () => {
  if (!textDraft && !textStart) textStart = clone(state);
};
$<HTMLTextAreaElement>("text-content").oninput = () => {
  const item = state.additions.find((a) => a.id === selected);
  if (!item || !doc) return;
  item.text = $<HTMLTextAreaElement>("text-content").value.slice(0, 10000);
  updateTextItem(item);
  if (item.text.trim()) {
    dirty = true;
    revokeOutput();
  }
  drawAdditions();
};
const textEditControls = [$("text-options"), $("color"), button("delete")];
for (const control of textEditControls) {
  control.addEventListener("focusout", (event) => {
    // Ink and Delete sit next to the text group in the toolbar.
    const next = event.relatedTarget;
    if (next instanceof Node && textEditControls.some((element) => element.contains(next))) return;
    if (textDraft || textStart) finishText();
  });
}
$<HTMLInputElement>("text-size").onchange = () => {
  const item = state.additions.find((a) => a.id === selected);
  if (!item || !doc) return;
  if (!textDraft && !textStart) remember();
  item.size = Math.min(
    72,
    Math.max(6, Number($<HTMLInputElement>("text-size").value) || 14),
  );
  updateTextItem(item);
  drawAdditions();
};
$<HTMLInputElement>("text-width").onchange = () => {
  const item = state.additions.find((a) => a.id === selected);
  if (!item || !doc || item.kind !== "text") return;
  if (!textDraft && !textStart) remember();
  item.w = Math.min(
    doc.viewports[pageIndex].width - item.x,
    Math.max(40, Number($<HTMLInputElement>("text-width").value) || 190),
  );
  updateTextItem(item);
  drawAdditions();
};
button("finish-text").onclick = () => {
  finishText();
  $("page").focus();
};
$<HTMLTextAreaElement>("text-content").onkeydown = (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    finishText();
    setTool("select");
    $("page").focus();
  } else if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    finishText();
    $("page").focus();
  }
};
$<HTMLSelectElement>("color").onchange = () => {
  const item = state.additions.find((a) => a.id === selected);
  if (!item || item.kind === "image") return;
  if (item.kind !== "text" || (!textDraft && !textStart)) remember();
  item.color = $<HTMLSelectElement>("color").value;
  drawAdditions();
};
$<HTMLSelectElement>("size").onchange = () => {
  const item = state.additions.find((a) => a.id === selected);
  if (!item || item.kind === "image") return;
  remember();
  item.size = Number($<HTMLSelectElement>("size").value);
  if (item.kind === "text") {
    updateTextItem(item);
    $<HTMLInputElement>("text-size").value = String(item.size);
  }
  drawAdditions();
};
function point(event: PointerEvent): Point {
  const rect = $("page").getBoundingClientRect();
  return {
    x: Math.max(
      0,
      Math.min(
        (event.clientX - rect.left) / zoom,
        doc!.viewports[pageIndex].width,
      ),
    ),
    y: Math.max(
      0,
      Math.min(
        (event.clientY - rect.top) / zoom,
        doc!.viewports[pageIndex].height,
      ),
    ),
  };
}
let aiming:
    | { id: number; start: Point; tool: string; circle?: Rect }
    | undefined,
  previewCircle: Rect | undefined;
function hidePreview() {
  previewPoint = undefined;
  previewCircle = undefined;
  aiming = undefined;
  hideStampCallout();
  const svg = $<HTMLElement>("tool-preview") as unknown as SVGSVGElement;
  svg.replaceChildren();
}
function hideStampCallout() {
  $("stamp-callout").hidden = true;
}
function positionStampCallout(event: PointerEvent) {
  const stamp = signatures.find((s) => s.id === selectedSignature);
  if (!stamp || tool !== "image") return hideStampCallout();
  const callout = $("stamp-callout");
  $<HTMLImageElement>("stamp-callout-image").src = stamp.image;
  callout.hidden = false;
  const width = callout.offsetWidth || 160,
    height = callout.offsetHeight || 64,
    half = width / 2 + 8,
    x = Math.max(half, Math.min(innerWidth - half, event.clientX));
  if (event.clientY - height - 30 < 8) {
    callout.dataset.side = "below";
    callout.style.left = `${x}px`;
    callout.style.top = `${event.clientY + 64}px`;
  } else {
    callout.dataset.side = "above";
    callout.style.left = `${x}px`;
    callout.style.top = `${event.clientY - 28}px`;
  }
}
function drawPreview() {
  if (!doc) return;
  const svg = $<HTMLElement>("tool-preview") as unknown as SVGSVGElement,
    viewport = doc.viewports[pageIndex];
  svg.setAttribute("viewBox", `0 0 ${viewport.width} ${viewport.height}`);
  svg.replaceChildren();
  if (!previewPoint || busy || tool === "select" || textDraft) return;
  const p = previewPoint,
    ghost = el("g", {
      class: "preview-ghost",
      "aria-hidden": "true",
    });
  if (tool === "text") {
    const item = placementFor("text", p);
    if (!item) return;
    ghost.append(
      el("rect", {
        x: item.x,
        y: item.y,
        width: item.w,
        height: Math.max(item.size * 1.25, 20),
        fill: "none",
        stroke: item.color,
        "stroke-width": 1 / zoom,
        "stroke-dasharray": `${3 / zoom}`,
      }),
      el("line", {
        x1: item.x,
        y1: item.y + 1,
        x2: item.x,
        y2: item.y + item.size + 2,
        stroke: item.color,
        "stroke-width": 1.5 / zoom,
      }),
      el("text", {
        x: item.x + 5,
        y: item.y + item.size,
        fill: item.color,
        "font-size": item.size,
        "font-family": "Space, sans-serif",
      }),
    );
    ghost.lastElementChild!.textContent = "Text";
  } else if (tool === "tick") {
    const item = placementFor("tick", p);
    if (!item) return;
    ghost.append(
      el("polyline", {
        points: tickPoints(item)
          .map((point) => `${point.x},${point.y}`)
          .join(" "),
        stroke: item.color,
        "stroke-width": item.size,
        fill: "none",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }),
    );
  } else if (tool === "image") {
    const item = placementFor("image", p);
    if (!item) return;
    ghost.append(
      el("image", {
        href: item.image || "",
        x: item.x,
        y: item.y,
        width: item.w,
        height: item.h,
        preserveAspectRatio: "none",
      }),
      el("rect", {
        x: item.x,
        y: item.y,
        width: item.w,
        height: item.h,
        fill: "none",
        stroke: "#c74400",
        "stroke-width": 1 / zoom,
        "stroke-dasharray": `${5 / zoom} ${3 / zoom}`,
        rx: 2 / zoom,
      }),
    );
  } else if (tool === "circle") {
    const box =
      previewCircle ||
      defaultCirclePlacement(p, viewport.width, viewport.height);
    ghost.append(
      el("circle", {
        cx: box.x + box.w / 2,
        cy: box.y + box.h / 2,
        r: circleRadius({
          ...box,
          size: Number($<HTMLSelectElement>("size").value),
        }),
        fill: "none",
        stroke: $<HTMLSelectElement>("color").value,
        "stroke-width": $<HTMLSelectElement>("size").value,
      }),
    );
  } else if (["pen", "highlight", "eraser"].includes(tool)) {
    const eraser = tool === "eraser",
      size = eraser
        ? Math.max(14 / zoom, 8)
        : tool === "highlight"
          ? 16
          : Number($<HTMLSelectElement>("size").value),
      color = eraser
        ? "#68707c"
        : tool === "highlight"
          ? "#efb900"
          : $<HTMLSelectElement>("color").value;
    ghost.append(
      el("circle", {
        cx: p.x,
        cy: p.y,
        r: size / 2,
        fill: eraser ? "none" : color,
        stroke: eraser ? color : "none",
        "stroke-width": eraser ? 1.5 / zoom : 0,
        "fill-opacity": tool === "highlight" ? 0.32 : 0.55,
        "stroke-dasharray": eraser ? `${3 / zoom}` : "",
      }),
    );
  }
  svg.append(ghost);
}
let gesture:
  | {
      id: number;
      start: Point;
      item?: Addition;
      before: Snapshot;
      resize?: boolean;
      moving?: Addition;
      moved?: boolean;
    }
  | undefined;
const pointers = new Map<number, Point>();
let pinch: { distance: number; zoom: number; ratio: number } | undefined;
function beginMove(event: PointerEvent, item: Addition, resize = false) {
  if (event.button !== 0) return;
  if (busy || (tool !== "select" && !(tool === "image" && item.kind === "image"))) return;
  event.preventDefault();
  event.stopPropagation();
  if (tool === "image") setTool("select");
  finishText();
  settleField();
  selected = item.id;
  showSelection();
  drawAdditions();
  gesture = {
    id: event.pointerId,
    start: point(event),
    moving: clone(item),
    before: clone(state),
    resize,
  };
  $("page").setPointerCapture(event.pointerId);
}
function bounds(item: Addition) {
  const p = item.points || [];
  if (p.length) {
    item.x = Math.min(...p.map((p) => p.x));
    item.y = Math.min(...p.map((p) => p.y));
    item.w = Math.max(3, Math.max(...p.map((p) => p.x)) - item.x);
    item.h = Math.max(3, Math.max(...p.map((p) => p.y)) - item.y);
  }
}
function erase(p: Point) {
  state.additions = state.additions.filter((item) => {
    if (item.page !== pageIndex || item.kind !== "ink") return true;
    const ps = item.points || [],
      radius = Math.max(7 / zoom, item.size / 2);
    return !ps.some((a, i) => {
      const b = ps[Math.max(0, i - 1)],
        dx = a.x - b.x,
        dy = a.y - b.y,
        length = dx * dx + dy * dy,
        t = length
          ? Math.max(
              0,
              Math.min(1, ((p.x - b.x) * dx + (p.y - b.y) * dy) / length),
            )
          : 0;
      return Math.hypot(p.x - b.x - dx * t, p.y - b.y - dy * t) < radius;
    });
  });
  drawAdditions();
}
$("page").onpointerdown = (event) => {
  // A second finger also uses button 0 and must reach pinch handling.
  if (event.button !== 0 || tool === "copy" || !doc || busy) return;
  if (
    event.target instanceof HTMLElement &&
    /INPUT|TEXTAREA|SELECT|OPTION/.test(event.target.tagName)
  )
    return;
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (pointers.size === 2 && tool !== "select") {
    if (gesture) state = gesture.before;
    gesture = undefined;
    hidePreview();
    const [a, b] = [...pointers.values()];
    pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y), zoom, ratio: 1 };
    drawAdditions();
    return;
  }
  if (tool === "select") {
    selected = "";
    hidePreview();
    showSelection();
    drawAdditions();
    return;
  }
  event.preventDefault();
  const p = point(event);
  $("page").setPointerCapture(event.pointerId);
  if (["text", "tick", "image", "circle"].includes(tool)) {
    if (tool === "image" && !chosenSignature())
      return openSignaturePicker();
    aiming = { id: event.pointerId, start: p, tool };
    previewPoint = p;
    previewCircle =
      tool === "circle"
        ? defaultCirclePlacement(p, doc.viewports[pageIndex].width, doc.viewports[pageIndex].height)
        : undefined;
    drawPreview();
    if (event.pointerType === "touch") positionStampCallout(event);
    return;
  }
  if (
    state.additions.length >= LIMITS.objects ||
    state.additions.reduce((n, a) => n + (a.points?.length || 0), 0) >=
      LIMITS.points
  )
    return status("Save a completed copy before adding more marks.", true);
  const item = newItem("ink");
  item.x = p.x;
  item.y = p.y;
  item.points = [p];
  if (tool === "highlight") {
    item.size = 16;
    item.color = "#efb900";
    item.opacity = 0.32;
  }
  gesture = {
    id: event.pointerId,
    start: p,
    item: tool === "eraser" ? undefined : item,
    before: clone(state),
  };
  if (tool === "eraser") erase(p);
};
$("page").onpointermove = (event) => {
  if(tool==="copy")return;
  if (pointers.has(event.pointerId))
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  if (pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinch.ratio =
      Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.distance);
    return;
  }
  if (!doc) return;
  const p = point(event);
  if (aiming && aiming.id === event.pointerId) {
    previewPoint = p;
    if (aiming.tool === "circle") {
      const viewport = doc.viewports[pageIndex];
      previewCircle = circleDragBox(
        aiming.start,
        p,
        viewport.width,
        viewport.height,
      ) || undefined;
    }
    drawPreview();
    if (aiming.tool === "image" && event.pointerType === "touch")
      positionStampCallout(event);
    return;
  }
  if (!gesture) {
    if (
      tool === "image" &&
      event.target instanceof Element &&
      event.target.closest('[data-kind="image"], .handle')
    ) {
      hidePreview();
      return;
    }
    if (tool !== "select" && event.pointerType !== "touch") {
      previewPoint = p;
      previewCircle = undefined;
      drawPreview();
    }
    return;
  }
  if (gesture.id !== event.pointerId) return;
  const dx = p.x - gesture.start.x,
    dy = p.y - gesture.start.y;
  if (gesture.moving) {
    const original = gesture.moving,
      item = state.additions.find((a) => a.id === original.id)!,
      viewport = doc.viewports[pageIndex];
    if (gesture.resize) {
      const box = resizeBox(
        item.kind,
        original,
        dx,
        dy,
        viewport.width,
        viewport.height,
      );
      item.w = box.w;
      item.h = box.h;
      if (item.kind === "text") updateTextItem(item);
      if (item.kind === "ink")
        item.points = original.points?.map((p) => ({
          x: item.x + ((p.x - original.x) * item.w) / original.w,
          y: item.y + ((p.y - original.y) * item.h) / original.h,
        }));
    } else {
      const bounds = item.kind === "text" ? itemBounds(item) : item;
      item.x = Math.max(
        0,
        Math.min(viewport.width - bounds.w, original.x + dx),
      );
      item.y = Math.max(
        0,
        Math.min(viewport.height - bounds.h, original.y + dy),
      );
      if (item.kind === "ink")
        item.points = original.points?.map((p) => ({
          x: p.x + item.x - original.x,
          y: p.y + item.y - original.y,
        }));
    }
    gesture.moved = true;
    drawAdditions();
  } else if (gesture.item) {
    const shape=$<HTMLSelectElement>("pen-shape").value;
    if(tool==="pen" && shape!=="free"){
      const {width,height}=doc.viewports[pageIndex];
      gesture.item.points=penPath(shape,gesture.start,p,gesture.item.size,width,height);
      bounds(gesture.item);
      drawAdditions(gesture.item);
      return;
    }
    const events = event.getCoalescedEvents?.() || [event];
    for (const e of events.length ? events : [event]) {
      const next = point(e),
        points = gesture.item.points!;
      if (
        points.length < 20000 &&
        Math.hypot(
          next.x - points[points.length - 1].x,
          next.y - points[points.length - 1].y,
        ) > 0.3
      )
        points.push(next);
    }
    bounds(gesture.item);
    drawAdditions(gesture.item);
  } else erase(p);
};
$("page").onpointerleave = () => {
  if (!aiming && !gesture) hidePreview();
};
function endGesture(event: PointerEvent, cancelled = false) {
  pointers.delete(event.pointerId);
  hideStampCallout();
  if (pinch) {
    if (pointers.size === 0) {
      zoom = Math.max(0.2, Math.min(3, pinch.zoom * pinch.ratio));
      zoomMode = "manual";
      pinch = undefined;
      hidePreview();
      void renderPage();
    }
    return;
  }
  if (aiming && aiming.id === event.pointerId) {
    const completed = aiming,
      p = previewPoint || completed.start;
    aiming = undefined;
    if (cancelled) {
      previewCircle = undefined;
      if (event.pointerType === "touch") hidePreview();
      else drawPreview();
      return;
    }
    place(p, completed.tool === "circle" ? previewCircle : undefined);
    return;
  }
  if (!gesture || gesture.id !== event.pointerId) return;
  const completed = gesture;
  gesture = undefined;
  if (cancelled) state = completed.before;
  else if (completed.item) {
    if (completed.item.points!.length === 1)
      completed.item.points!.push({
        x: completed.item.x + 0.1,
        y: completed.item.y,
      });
    bounds(completed.item);
    remember(completed.before);
    state.additions.push(completed.item);
  } else if (JSON.stringify(completed.before) !== JSON.stringify(state)) {
    remember(completed.before);
    checkFieldOverlap(state.additions.find(a => a.id === selected));
  }
  drawAdditions();
}
$("page").onpointerup = (e) => endGesture(e);
$("page").onpointercancel = (e) => endGesture(e, true);
function removeSelected() {
  if (!selected) return;
  if (textDraft && textDraft.id === selected) {
    state.additions = state.additions.filter((a) => a.id !== selected);
    textDraft = undefined;
    textStart = undefined;
    selected = "";
    dirty = hasUnexportedEdits();
    syncChrome();
    updateHistory();
    showSelection();
    drawAdditions();
    return;
  }
  remember(textStart ?? state);
  textStart = undefined;
  state.additions = state.additions.filter((a) => a.id !== selected);
  selected = "";
  showSelection();
  drawAdditions();
}
button("delete").onclick = removeSelected;
function clearField(field = focusedField) {
  if (!field || !doc) return;
  settleField();
  remember();
  const value = state.values[field];
  state.values[field] = Array.isArray(value)
    ? []
    : typeof value === "boolean"
      ? false
      : "";
  renderFields();
  const input = document.querySelector<HTMLElement>(
    `[data-field="${CSS.escape(field)}"]`,
  );
  input?.focus();
  status("Field cleared. Save PDF to include the change.");
}
button("clear-field").onclick = () => clearField();
button("clear-field-inline").onclick = () =>
  clearField(button("clear-field-inline").dataset.clearField || focusedField);
function objectKey(event: KeyboardEvent, item: Addition) {
  // Tab and modifier keys must leave the focused SVG node intact.
  if (event.metaKey || event.ctrlKey || event.altKey ||
      !/^(Enter| |Arrow(Left|Right|Up|Down)|Delete|Backspace|[+=-])$/.test(event.key))
    return;
  if (tool === "image" && item.kind === "image") setTool("select");
  if (tool !== "select") return;
  selected = item.id;
  if (event.key === "Delete" || event.key === "Backspace") {
    event.preventDefault();
    removeSelected();
    return;
  }
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    showSelection();
    if (item.kind === "text") $<HTMLTextAreaElement>("text-content").focus();
    else {
      drawAdditions();
      focusAddition(item);
    }
    return;
  }
  const movement: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  if (movement[event.key]) {
    event.preventDefault();
    remember();
    const [dx, dy] = movement[event.key],
      n = event.shiftKey ? 10 : 1,
      oldX = item.x,
      oldY = item.y,
      viewport = doc!.viewports[pageIndex];
    item.x = Math.max(0, Math.min(viewport.width - item.w, item.x + dx * n));
    item.y = Math.max(0, Math.min(viewport.height - item.h, item.y + dy * n));
    if (item.points)
      item.points = item.points.map((p) => ({
        x: p.x + item.x - oldX,
        y: p.y + item.y - oldY,
      }));
  }
  if (["+", "-", "="].includes(event.key)) {
    event.preventDefault();
    remember();
    const factor = event.key === "-" ? 0.9 : 1.1,
      viewport = doc!.viewports[pageIndex],
      box = resizeBox(
        item.kind,
        item,
        item.w * (factor - 1),
        item.h * (factor - 1),
        viewport.width,
        viewport.height,
      );
    const sx = box.w / item.w,
      sy = box.h / item.h;
    item.w = box.w;
    item.h = box.h;
    if (item.kind === "text") updateTextItem(item);
    if (item.points)
      item.points = item.points.map((p) => ({
        x: item.x + (p.x - item.x) * sx,
        y: item.y + (p.y - item.y) * sy,
      }));
  }
  showSelection();
  drawAdditions();
  checkFieldOverlap(item);
  document
    .querySelector<SVGGElement>(`[data-object="${CSS.escape(item.id)}"]`)
    ?.focus();
}
$("page").onkeydown = (event) => {
  if (
    event.target === $("page") &&
    event.key === "Enter" &&
    ["text", "tick", "circle", "image"].includes(tool) &&
    doc
  ) {
    event.preventDefault();
    const viewport = doc.viewports[pageIndex];
    // Enter has no pointer position. Try nearby open space before falling back
    // to the usual starting point and the existing overlap warning.
    const origin = { x: viewport.width * 0.3, y: viewport.height * 0.3 };
    if (tool === "tick" || tool === "circle" || tool === "image") {
      const existing = state.additions.filter(item => item.page === pageIndex).map(itemBounds);
      const margin = 16;
      for (const row of [0, 1, -1, 2, 3]) {
        for (const column of [0, 1, -1, 2, 3]) {
          const point = {
            x: origin.x + column * viewport.width * 0.16,
            y: origin.y + row * viewport.height * 0.16,
          };
          const candidate = placementFor(tool, point);
          if (!candidate || coveredField(candidate, margin)) continue;
          const box = itemBounds(candidate);
          if (existing.some(other =>
            box.x - margin < other.x + other.w && box.x + box.w + margin > other.x &&
            box.y - margin < other.y + other.h && box.y + box.h + margin > other.y
          )) continue;
          place(point);
          return;
        }
      }
    }
    place(origin);
  }
};
function undo() {
  settleField();
  const previous = history.pop();
  if (!previous) return;
  future.push(clone(state));
  state = previous;
  dirty = hasUnexportedEdits();
  revokeOutput();
  selected = "";
  renderFields();
  drawAdditions();
  showSelection();
  updateHistory();
}
function redo() {
  settleField();
  const next = future.pop();
  if (!next) return;
  history.push(clone(state));
  state = next;
  dirty = hasUnexportedEdits();
  revokeOutput();
  selected = "";
  renderFields();
  drawAdditions();
  showSelection();
  updateHistory();
}
button("undo").onclick = undo;
button("redo").onclick = redo;
// Keep history visible beside Open/Save on narrow screens, without another row.
const mobileHistory = document.createElement("div");
mobileHistory.className = "mobile-history";
for (const [id, action] of [
  ["undo", undo],
  ["redo", redo],
] as const) {
  const copy = button(id).cloneNode(true) as HTMLButtonElement;
  copy.id = `${id}-mobile`;
  copy.onclick = action;
  mobileHistory.append(copy);
}
headerActions.insertBefore(mobileHistory, button("more-actions"));
const MAX_SIGNATURES = 6,
  MAX_SIGNATURE_MEMORY = 20 * 1024 * 1024,
  signaturePicker = $("signature-tray"),
  pageControls = document.querySelector<HTMLElement>(".page-bar")!;
function pickerIsOpen() {
  return signaturePicker.matches(":popover-open");
}
function closeSignaturePicker(focusButton = false) {
  if (pickerIsOpen()) signaturePicker.hidePopover();
  signaturePickerOpen = false;
  button("signature").setAttribute("aria-expanded", "false");
  if (focusButton) button("signature").focus({ preventScroll: true });
}
function positionSignaturePicker() {
  const margin = 8;
  if (!matchMedia("(min-width: 701px)").matches) {
    for (const property of [
      "left",
      "top",
      "right",
      "width",
      "max-height",
      "--caret-x",
    ])
      signaturePicker.style.removeProperty(property);
    const pickerBottom = pageControls.getBoundingClientRect().top - margin;
    signaturePicker.style.setProperty(
      "--signature-bottom",
      `${innerHeight - pickerBottom}px`,
    );
    signaturePicker.style.setProperty(
      "--signature-space",
      `${Math.max(0, pickerBottom - margin)}px`,
    );
    signaturePicker.dataset.placement = "below";
    return;
  }
  if (!pickerIsOpen()) return;
  const rect = button("signature").getBoundingClientRect(),
    width = Math.min(360, innerWidth - margin * 2);
  signaturePicker.style.width = `${width}px`;
  signaturePicker.style.maxHeight = "";
  signaturePicker.style.left = `${margin}px`;
  signaturePicker.style.top = `${margin}px`;
  const height = signaturePicker.getBoundingClientRect().height,
    left = Math.max(
      margin,
      Math.min(rect.left, innerWidth - width - margin),
    );
  let top = rect.bottom + 8;
  signaturePicker.dataset.placement = "below";
  if (top + height > innerHeight - margin) {
    const above = rect.top - 8 - height;
    if (above >= margin) {
      top = above;
      signaturePicker.dataset.placement = "above";
    } else {
      signaturePicker.style.maxHeight = `${Math.max(180, innerHeight - margin * 2)}px`;
      top = margin;
    }
  }
  signaturePicker.style.left = `${left}px`;
  signaturePicker.style.top = `${top}px`;
  signaturePicker.style.setProperty(
    "--caret-x",
    `${Math.max(16, Math.min(width - 16, rect.left + rect.width / 2 - left))}px`,
  );
}
function renderSignaturePicker() {
  const list = $("signature-list"),
    stamp = signatures.find((s) => s.id === selectedSignature);
  list.replaceChildren();
  signatures.forEach((entry, index) => {
    const item = document.createElement("li"),
      choose = document.createElement("button"),
      remove = document.createElement("button");
    choose.type = "button";
    choose.className = "stamp-option";
    choose.setAttribute("aria-pressed", String(entry.id === selectedSignature));
    choose.title = `${entry.name} — use this stamp`;
    choose.onclick = () => {
      selectedSignature = entry.id;
      renderSignaturePicker();
      setTool("image");
      closeSignaturePicker();
      $("page").focus({ preventScroll: true });
      status(
        `${entry.name} ready. Click the page to place it or drop a PDF to sign page 1.`,
      );
    };
    const image = document.createElement("img");
    image.src = entry.image;
    image.alt = "";
    const label = document.createElement("span");
    label.textContent = entry.name;
    choose.append(image, label);
    remove.type = "button";
    remove.className = "stamp-remove";
    remove.textContent = "×";
    remove.title = `Remove ${entry.name} from the picker`;
    remove.setAttribute("aria-label", `Remove ${entry.name} from the picker`);
    remove.onclick = () => {
      if (selectedSignature === entry.id)
        selectedSignature =
          signatures[index + 1]?.id || signatures[index - 1]?.id || "";
      signatures = signatures.filter((s) => s.id !== entry.id);
      renderSignaturePicker();
      syncToolChrome();
      if (!signatures.length && tool === "image") setTool("select");
      else if (signatures.length)
        document
          .querySelector<HTMLButtonElement>(".stamp-option")
          ?.focus({ preventScroll: true });
      status(
        "Removed from the picker. Stamps already placed on the page are unchanged.",
      );
    };
    item.append(choose, remove);
    list.append(item);
  });
  $("signature-empty").hidden = signatures.length > 0;
  $("signature-list").hidden = signatures.length === 0;
  $("signature-count").textContent = `${signatures.length} of ${MAX_SIGNATURES}`;
  $("signature-preview").hidden = !stamp;
  if (stamp) {
    $<HTMLImageElement>("signature-preview-image").src = stamp.image;
    $("signature-preview-name").textContent = stamp.name;
  } else {
    $("signature-preview-image").removeAttribute("src");
    $("signature-preview-name").textContent = "";
  }
  for (const control of document.querySelectorAll<HTMLButtonElement>(
    "[data-stamp-scale]",
  ))
    control.setAttribute(
      "aria-pressed",
      String(
        Math.abs(
          signatureScale - Number(control.dataset.stampScale),
        ) < 0.001,
      ),
    );
  button("draw-signature").disabled = button("add-signature").disabled =
    signatures.length >= MAX_SIGNATURES;
  $<HTMLInputElement>("reuse-signature").checked = stamp?.reuseDrawing ?? reuseSignature;
  $("reuse-label").textContent = stamp?.reuseDrawing !== undefined
    ? "Reuse this drawing in this tab"
    : "Reuse PNGs in this tab";
}
function focusSignaturePicker() {
  requestAnimationFrame(() => {
    const focusTarget =
      signatures.find((s) => s.id === selectedSignature) &&
      document.querySelector<HTMLButtonElement>(".stamp-option");
    (focusTarget || button("add-signature")).focus({ preventScroll: true });
  });
}
function openSignaturePicker() {
  if (!selectedSignature && signatures.length)
    selectedSignature = signatures[0].id;
  syncToolChrome();
  if (!pickerIsOpen()) {
    try {
      signaturePicker.showPopover();
    } catch {
      // The toggle handler still reflects the open state in old engines.
    }
  }
  signaturePickerOpen = true;
  button("signature").setAttribute("aria-expanded", "true");
}
signaturePicker.addEventListener("beforetoggle", (event) => {
  if (event.newState === "open") positionSignaturePicker();
  else signatureRead++;
});
signaturePicker.addEventListener("toggle", (event) => {
  const open = (event as Event & { newState?: string }).newState === "open";
  signaturePickerOpen = open;
  button("signature").setAttribute("aria-expanded", String(open));
  if (open) {
    renderSignaturePicker();
    positionSignaturePicker();
    focusSignaturePicker();
  } else {
    hideStampCallout();
  }
});
let fitTimer = 0;
function refitAfterResize() {
  clearTimeout(fitTimer);
  fitTimer = window.setTimeout(() => {
    if (!doc || zoomMode !== "fit") return;
    if (busy || gesture || aiming || pinch) {
      refitAfterResize();
      return;
    }
    const next = measureFitZoom(doc.viewports[pageIndex]);
    if (Math.abs(next - zoom) < 0.001) return;
    const active = document.activeElement;
    if (active && $("fields").contains(active)) {
      active.addEventListener("blur", refitAfterResize, { once: true });
      return;
    }
    const workspace = $("workspace");
    const scroll = workspace.scrollTop / zoom;
    zoom = next;
    hidePreview();
    void renderPage();
    workspace.scrollTop = scroll * zoom;
  }, 120);
}
window.addEventListener("resize", () => {
  if (pickerIsOpen()) positionSignaturePicker();
  refitAfterResize();
});
// A tap meant to dismiss the picker must not also stamp the document.
document.addEventListener(
  "pointerdown",
  (event) => {
    if (!signaturePickerOpen) return;
    const target = event.target as Node;
    if (
      signaturePicker.contains(target) ||
      button("signature").contains(target)
    )
      return;
    if ($("page").contains(target)) {
      event.preventDefault();
      event.stopPropagation();
      closeSignaturePicker();
    }
  },
  true,
);
// The Signature button is a native popover invoker: clicking it toggles the
// picker, and choosing a stamp is what activates the stamp tool.
button("add-signature").onclick = () => {
  $("signature-error").textContent = "";
  positionSignaturePicker();
  $<HTMLInputElement>("signature-file").click();
};
button("close-signature-tray").onclick = () => closeSignaturePicker(true);
$<HTMLInputElement>("reuse-signature").onchange = (event) => {
  const stamp = chosenSignature();
  const enabled = (event.currentTarget as HTMLInputElement).checked;
  if (stamp?.reuseDrawing !== undefined) stamp.reuseDrawing = enabled;
  else reuseSignature = enabled;
  syncToolChrome();
};
for (const control of document.querySelectorAll<HTMLButtonElement>(
  "[data-stamp-scale]",
)) {
  control.onclick = () => {
    signatureScale = Number(control.dataset.stampScale) || 1;
    renderSignaturePicker();
    if (pickerIsOpen()) positionSignaturePicker();
  };
}
function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(Error("The PNG could not be read."));
    reader.readAsDataURL(blob);
  });
}
async function trimmedSignature(file: File) {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw Error("This browser could not read the PNG.");
    context.drawImage(bitmap, 0, 0);
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    let left = bitmap.width,
      top = bitmap.height,
      right = -1,
      bottom = -1;
    for (let y = 0; y < bitmap.height; y++)
      for (let x = 0; x < bitmap.width; x++)
        if (data[(y * bitmap.width + x) * 4 + 3] > 0) {
          if (x < left) left = x;
          if (x > right) right = x;
          if (y < top) top = y;
          if (y > bottom) bottom = y;
        }
    if (right < left || bottom < top)
      throw Error("That PNG is fully transparent. Choose a visible signature.");
    const width = right - left + 1,
      height = bottom - top + 1;
    if (width === bitmap.width && height === bitmap.height)
      return { image: await readAsDataUrl(file), ratio: width / height };
    const cropped = document.createElement("canvas");
    cropped.width = width;
    cropped.height = height;
    cropped
      .getContext("2d")
      ?.drawImage(bitmap, left, top, width, height, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      cropped.toBlob(resolve, "image/png"),
    );
    if (!blob) throw Error("The PNG could not be prepared.");
    return { image: await readAsDataUrl(blob), ratio: width / height };
  } finally {
    bitmap.close();
  }
}
function signatureError(message: string) {
  if (!pickerIsOpen()) {
    status(message, true);
    return;
  }
  $("signature-error").textContent = message;
  positionSignaturePicker();
}

// Only a deliberate paste inside the open picker can supply a file. Leave
// text pastes and the clipboard outside this panel entirely to the browser.
signaturePicker.addEventListener("paste", (event) => {
  if (!pickerIsOpen() || !doc || busy || event.defaultPrevented) return;
  const files = event.clipboardData?.files;
  if (!files?.length) return;
  event.preventDefault();
  if (files.length !== 1 || files[0].type !== "image/png") {
    signatureRead++;
    signatureError("Paste one PNG image or choose Add PNG.");
    return;
  }
  void importSignature(files[0]);
});

$<HTMLInputElement>("signature-file").onchange = (event) => {
  const input = event.target as HTMLInputElement,
    file = input.files?.[0];
  input.value = "";
  if (file) void importSignature(file);
};

const drawingDialog = $<HTMLDialogElement>("drawing-dialog");
const showDrawing = signaturePad(drawingDialog, (file, repeat) => {
  void importSignature(file, repeat);
});
button("draw-signature").onclick = () => {
  closeSignaturePicker(true);
  showDrawing();
};

async function importSignature(file: File, reuseDrawing?: boolean) {
  const read = ++signatureRead;
  const target = doc;
  const current = () => read === signatureRead && target === doc && !busy;
  $("signature-error").textContent = "";
  if (file.size > LIMITS.signature)
    return signatureError("Choose a PNG signature smaller than 5 MB.");
  if (signatures.length >= MAX_SIGNATURES)
    return signatureError(
      `The picker holds ${MAX_SIGNATURES} signatures. Remove one before adding another.`,
    );
  if (
    signatures.reduce((total, stamp) => total + stamp.bytes, 0) + file.size >
    MAX_SIGNATURE_MEMORY
  )
    return signatureError(
      "The signature picker is full. Remove a signature before adding another.",
    );
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!current()) return;
    if (![137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v))
      throw Error("Choose a PNG image for your signature.");
    const view = new DataView(bytes.buffer),
      w = view.getUint32(16),
      h = view.getUint32(20);
    if (!w || !h || w * h > 8_000_000 || w > 8192 || h > 8192)
      throw Error("Use a PNG signature up to 8 million pixels.");
    const trimmed = await trimmedSignature(file);
    if (!current()) return;
    const stamp: SignatureStamp = {
      id: crypto.randomUUID(),
      name: `Signature ${++signatureSequence}`,
      image: trimmed.image,
      ratio: trimmed.ratio,
      bytes: file.size,
      reuseDrawing,
    };
    signatures.push(stamp);
    selectedSignature = stamp.id;
    renderSignaturePicker();
    setTool("image");
    closeSignaturePicker();
    syncToolChrome();
    $("page").focus({ preventScroll: true });
    status(
      "Signature ready. Click the page to place it or drop a PDF to sign page 1.",
    );
  } catch (e) {
    if (current())
      signatureError(
        e instanceof Error ? e.message : "The signature could not be opened.",
      );
  }
}
async function changePage(index: number) {
  if (!doc) return;
  finishText();
  focusedField = "";
  button("clear-field").hidden = true;
  button("clear-field-inline").hidden = true;
  settleField();
  $("find-layer").replaceChildren();
  pageIndex = Math.max(0, Math.min(doc.viewports.length - 1, index));
  selected = "";
  hidePreview();
  showSelection();
  if (zoomMode === "fit") fit();
  const rendering = renderPage();
  $("workspace").scrollTo(0, 0);
  await rendering;
}
button("next-blank").onclick = async () => {
  if (!doc || busy || $("page").inert) return;
  const { next } = blankFields(doc.widgets, state.values, pageIndex, focusedField);
  if (next) void jumpTo(next);
};
async function jumpTo(next: { page: number; name: string } | Addition) {
  if (!doc || busy || $("page").inert) return;
  if (next.page !== pageIndex) {
    const expected = renderGeneration + 1;
    await changePage(next.page);
    if (expected !== renderGeneration || $("page").inert || tool !== "select") return;
  }
  if ("kind" in next) {
    if (!state.additions.includes(next)) return;
    selected = next.id;
    showSelection();
    drawAdditions();
    focusAddition(next);
    document.querySelector(`[data-object="${next.id}"]`)?.scrollIntoView({ block: "center", inline: "nearest" });
    checkFieldOverlap(next);
    return;
  }
  const peers = Array.from($("fields").querySelectorAll<HTMLInputElement>("[data-field]:enabled"))
    .filter(el => el.dataset.field === next.name);
  const input = peers.find(el => el.checked) ?? peers[0];
  input?.focus({ preventScroll: true });
  input?.scrollIntoView({ block: "center", inline: "nearest" });
}
function reviewLabel(label: string | undefined, name: string) {
  if (label?.trim()) return label.trim();
  const words = readableFieldName(name) || "Form field";
  return words[0].toUpperCase() + words.slice(1);
}
const fillDialog = $<HTMLDialogElement>("fill-dialog");
const fillList = $<HTMLFormElement>("fill-list");
fillList.onsubmit = event => event.preventDefault();
// A single draft spans all editable pages. The canvas, zoom and document
// history stay unchanged until Apply, including when fields repeat on pages.
let pendingFields: Map<string, FieldValue> | undefined;
let formPages: number[] = [];
const fillPage = $<HTMLSelectElement>("fill-page");
function editableField(widget: Widget) {
  return !!widget.fieldName && !widget.readOnly && Object.hasOwn(state.values, widget.fieldName);
}
function closeFill() {
  pendingFields = undefined;
  formPages = [];
  fillPage.replaceChildren();
  fillList.replaceChildren();
  $("fill-summary").textContent = "";
  fillDialog.close();
}
function describeDraft() {
  if (!pendingFields) return;
  const count = pendingFields.size;
  $("fill-summary").textContent = count === 0
    ? "Changes stay here until you apply them."
    : count === 1 ? "1 field changed" : count + " fields changed";
  button("fill-review").disabled = !count;
}
function showFormPage(index: number) {
  const page = formPages[index];
  if (!doc || page === undefined || !pendingFields) return;
  fillPage.selectedIndex = index;
  button("fill-prev").disabled = index === 0;
  button("fill-next").disabled = index === formPages.length - 1;
  $("fill-nav").hidden = formPages.length < 2;
  $("fill-title").textContent = "Fill form · Page " + (page + 1);
  const controls = document.createDocumentFragment();
  for (const widget of doc.widgets[page]) {
    if (!editableField(widget)) continue;
    const value = pendingFields.get(widget.fieldName) ?? state.values[widget.fieldName];
    controls.append(fieldControl(widget, value));
  }
  fillForm(controls, fillList, state.values, pendingFields, describeDraft);
  button("fill-review").textContent = "Review edits";
  fillList.scrollTop = 0;
  if (fillDialog.open) $("fill-title").focus();
}
fillPage.onchange = () => showFormPage(fillPage.selectedIndex);
button("fill-prev").onclick = () => showFormPage(fillPage.selectedIndex - 1);
button("fill-next").onclick = () => showFormPage(fillPage.selectedIndex + 1);
button("fill-review").onclick = () => {
  if (!doc || !pendingFields) return;
  if (fillList.querySelector("button")) {
    showFormPage(fillPage.selectedIndex);
    return;
  }
  const changes = pendingFields;
  const seen = new Set<string>();
  const pages = doc.widgets;
  fillList.replaceChildren();
  $("fill-title").textContent = "Review edits";
  $("fill-nav").hidden = true;
  formPages.forEach((page, index) => {
    for (const field of pages[page]) {
      const name = field.fieldName;
      if (!editableField(field) || !changes.has(name) || seen.has(name)) continue;
      seen.add(name);
      const row = document.createElement("button");
      row.type = "button";
      const number = document.createElement("small");
      number.textContent = "Page " + (page + 1);
      const label = document.createElement("span");
      label.textContent = reviewLabel(field.alternativeText, name);
      const arrow = document.createElement("span");
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "→";
      row.append(number, label, arrow);
      row.onclick = () => {
        showFormPage(index);
        for (const input of fillList.querySelectorAll<HTMLElement>("[data-draft]")) {
          if (input.dataset.draft === name) { input.focus(); break; }
        }
      };
      fillList.append(row);
    }
  });
  button("fill-review").textContent = "Back to form";
  fillList.scrollTop = 0;
  $("fill-title").focus();
};
button("fill-form").onclick = () => {
  if (!doc || busy || $("page").inert) return;
  settleField();
  formPages = doc.widgets.flatMap((page, index) => page.some(editableField) ? [index] : []);
  if (!formPages.length) return;
  pendingFields = new Map();
  for (const page of formPages) fillPage.add(new Option("Page " + (page + 1), String(page)));
  const start = formPages.findIndex(page => page >= pageIndex);
  showFormPage(Math.max(0, start));
  describeDraft();
  fillDialog.showModal();
};
button("fill-cancel").onclick = closeFill;
fillDialog.oncancel = closeFill;
button("fill-apply").onclick = () => {
  if (pendingFields?.size) {
    remember();
    for (const [name, value] of pendingFields) state.values[name] = value;
    focusedField = "";
    button("clear-field").hidden = button("clear-field-inline").hidden = true;
    dirty = hasUnexportedEdits();
    renderFields();
    syncChrome();
    status("Form updated. Save PDF to download your changes.");
  }
  closeFill();
};
const reviewDialog = $<HTMLDialogElement>("review-dialog");
const reviewList = $("review-list");
const reviewSearch = $<HTMLInputElement>("review-search");
const reviewCount = $("review-count");
// Index only labels and status for this open dialog. Never include answers.
const reviewRows: { control: HTMLButtonElement; heading: HTMLElement; text: string; page: number; status?: string }[] = [];
reviewSearch.oninput = () => {
  const query = reviewSearch.value.trim().toLowerCase();
  const page = /\bpage\s+(\d+)\b/.exec(query);
  const terms = query.replace(page?.[0] ?? "", "").trim().split(/\s+/);
  let visible = 0;
  const headings = new Set<HTMLElement>();
  for (const row of reviewRows) {
    const matches = (!page || row.page === Number(page[1])) && terms.every(term =>
      term === "checked" || term === "unchecked" ? row.status === term : row.text.includes(term),
    );
    if (row.control.hidden === matches) row.control.hidden = !matches;
    if (matches) {
      visible++;
      headings.add(row.heading);
    }
  }
  for (const heading of reviewList.querySelectorAll("h3")) heading.hidden = !headings.has(heading);
  reviewCount.textContent = !query ? "" : visible === 0
    ? "No matches. Try a field label, mark or page number."
    : visible === 1 ? "1 match" : `${visible} matches`;
  reviewList.scrollTop = 0;
};
reviewSearch.onkeydown = (event) => {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  reviewRows.find(row => !row.control.hidden)?.control.focus();
};
function resetReview() {
  reviewRows.length = 0;
  reviewSearch.value = "";
  reviewCount.textContent = "";
  reviewList.replaceChildren();
}
function closeReview() {
  reviewDialog.close();
  resetReview();
}
button("review-close").onclick = closeReview;
reviewDialog.oncancel = resetReview;
button("review").onclick = () => {
  if (!doc || busy || $("page").inert) return;
  settleField();
  const fields = reviewFields(doc.widgets, state.values);
  const missing = fields.filter(field => field.missing);
  const marks = state.additions.map((item, index) => ({ item, index, field: coveredField(item) }));
  const warnings = marks.filter(mark => mark.field);
  resetReview();
  $("review-summary").textContent = [
    missing.length ? `${missing.length} required ${missing.length === 1 ? "field needs" : "fields need"} an answer.` : "",
    warnings.length ? "A form field may cover a mark in the saved PDF." : "",
    "Choose a field or mark to go to it.",
  ].filter(Boolean).join(" ");
  let currentHeading: HTMLElement;
  function row(name: string, detail: string, target: Parameters<typeof jumpTo>[0], status?: string) {
    const control = document.createElement("button");
    const title = document.createElement("span");
    title.textContent = name;
    const note = document.createElement("small");
    note.textContent = `Page ${target.page + 1} · ${detail}`;
    control.append(title, note);
    control.onclick = () => {
      closeReview();
      void jumpTo(target);
    };
    reviewRows.push({control, status: status?.toLowerCase(), heading: currentHeading, text: (name + " " + note.textContent).toLowerCase(), page: target.page + 1});
    reviewList.append(control);
  }
  function heading(label: string) {
    const title = document.createElement("h3");
    title.textContent = label;
    currentHeading = title;
    reviewList.append(title);
  }
  for (const attention of [true, false]) {
    const group = fields.filter(field => field.missing === attention);
    const additions = marks.filter(mark => !!mark.field === attention);
    if (attention && (group.length || additions.length)) heading("Check before saving");
    if (!attention && group.length) heading("Fields");
    for (const field of group)
      row(reviewLabel(field.label, field.name),
        (field.required ? "Required · " : "") + field.status, field, field.status);
    if (!attention && additions.length) heading("Marks");
    for (const { item, field, index } of additions) {
      const name = item.kind === "image" ? "Signature" : item.kind === "ink" && item.opacity !== undefined && item.opacity < 1 ? "Highlight" : item.kind[0].toUpperCase() + item.kind.slice(1);
      row(marks.length > 1 ? `${index+1}. ${name}` : name, field ? "Overlaps " + reviewLabel(field.alternativeText, field.fieldName) : "Select mark", item);
    }
  }
  reviewDialog.showModal();
  reviewList.scrollTop = 0;
};
const pagesDialog = $<HTMLDialogElement>("pages-dialog");
let clearPages: (() => void) | undefined;
let pagesReturn = button("more-actions");
function closePages() {
  clearPages?.();
  clearPages = undefined;
  pagesDialog.close();
  pagesReturn.focus({ preventScroll: true });
}
pagesDialog.oncancel = closePages;
button("pages-close").onclick = closePages;
button("browse-pages").onclick = button("review-pages").onclick = () => {
  if (!doc || busy || $("page").inert || pagesDialog.open) return;
  pagesReturn = button(reviewDialog.open ? "review" : "more-actions");
  if (reviewDialog.open) closeReview();
  if (documentMenu.matches(":popover-open")) documentMenu.hidePopover();
  settleField();
  finishText();
  $("pages-title").textContent = "Browse " + doc.viewports.length + " pages";
  const list = $("pages-list");
  clearPages = pagePicker(list, doc, state, pageIndex, async index => {
    closePages();
    if (index !== pageIndex) await changePage(index);
    $("page").focus({ preventScroll: true });
  });
  pagesDialog.showModal();
  const current = list.querySelector<HTMLButtonElement>('[aria-current="page"]');
  current?.focus({preventScroll:true});
  current?.scrollIntoView({block:"center"});
};
const showFind = findDialog(async (source, index) => {
  if (doc !== source || busy) return false;
  await changePage(index);
  if (doc !== source || pageIndex !== index || $("page").inert) return false;
  $("page").focus({preventScroll:true});
  return true;
});
function openFind() {
  if (!doc || busy || $("page").inert) return;
  if (documentMenu.matches(":popover-open")) documentMenu.hidePopover();
  finishText();
  settleField();
  showFind(doc, pageIndex);
}
button("find").onclick = button("quick-find").onclick = openFind;
button("exit-copy").onclick = () => setTool("select");
button("highlight-copy").onpointerdown = (event) => event.preventDefault();
button("highlight-copy").onclick = () => {
  const selection = window.getSelection();
  if (!doc || busy || tool !== "copy") return;
  const layer = $("original-text");
  if (
    !selection?.rangeCount ||
    selection.isCollapsed ||
    !layer.contains(selection.anchorNode) ||
    !layer.contains(selection.focusNode)
  )
    return status("Select the words on the page first.");
  const page = $("page").getBoundingClientRect();
  const marks: Addition[] = [];
  const range = selection.getRangeAt(0);
  const seen = new Set<string>();
  for (const rect of range.getClientRects()) {
    const key = [rect.x, rect.y, rect.width, rect.height].join();
    if (seen.has(key) || rect.width < 1 || rect.height < 1) continue;
    seen.add(key);
    const left = Math.max(0, (rect.left - page.left) / zoom),
      top = Math.max(0, (rect.top - page.top) / zoom);
    const right = Math.min(page.width / zoom, (rect.right - page.left) / zoom),
      bottom = Math.min(page.height / zoom, (rect.bottom - page.top) / zoom);
    if (right <= left || bottom <= top) continue;
    const vertical = doc.viewports[pageIndex].rotation % 180 !== 0;
    const size = Math.min(right - left, bottom - top);
    const points = vertical
      ? [
          { x: (left + right) / 2, y: top + size / 2 },
          { x: (left + right) / 2, y: bottom - size / 2 },
        ]
      : [
          { x: left + size / 2, y: (top + bottom) / 2 },
          { x: right - size / 2, y: (top + bottom) / 2 },
        ];
    const item = {
      ...newItem("ink"),
      points,
      size,
      color: "#efb900",
      opacity: 0.32,
    };
    bounds(item);
    marks.push(item);
  }
  if (!marks.length) return;
  if (
    marks.length + state.additions.length > LIMITS.objects ||
    marks.length * 2 +
      state.additions.reduce((n, a) => n + (a.points?.length || 0), 0) >
      LIMITS.points
  )
    return status("Choose a shorter passage.", true);
  remember();
  state.additions.push(...marks);
  selection.removeAllRanges();
  drawAdditions();
  updateHistory();
};
button("read").onclick = () => {
  if (!doc || busy || $("page").inert) return;
  closeSignaturePicker();
  finishText();
  settleField();
  const workspace = $("workspace"),
    source = doc;
  const part = workspace.scrollTop / $("page").offsetHeight;
  readDocument(source, clone(state), pageIndex, part, async (index, offset) => {
    if (doc !== source) return;
    selected = "";
    setTool("select");
    if (pageIndex !== index) await changePage(index);
    if (doc !== source || pageIndex !== index || $("page").inert) return;
    workspace.scrollTop = offset * $("page").offsetHeight;
    $("page").focus({ preventScroll: true });
  });
};
button("organise").onclick = () => {
  if (!doc || busy) return;
  finishText();
  settleField();
  void organise(doc, clone(state), pageIndex);
};
button("start-pages").onclick = () => {
  openRevision++;
  void organise();
};
$("page").addEventListener("pointerdown", () =>
  $("find-layer").replaceChildren(),
);
button("previous").onclick = () => changePage(pageIndex - 1);
button("next").onclick = () => changePage(pageIndex + 1);
$<HTMLSelectElement>("page-number").onchange = () =>
  changePage(Number($<HTMLSelectElement>("page-number").value));
function setZoom(value: number) {
  if (!doc) return;
  settleField();
  const workspace = $("workspace"),
    box = workspace.getBoundingClientRect();
  const page = $("page").getBoundingClientRect();
  const cx = box.left + box.width / 2,
    cy = box.top + box.height / 2;
  const x = (cx - page.left) / zoom,
    y = (cy - page.top) / zoom;
  zoomMode = "manual";
  zoom = Math.max(0.15, Math.min(3, value));
  hidePreview();
  void renderPage();
  const next = $("page").getBoundingClientRect();
  workspace.scrollBy(next.left + x * zoom - cx, next.top + y * zoom - cy);
}
button("zoom-label").onclick = () => setZoom(1);
button("zoom-in").onclick = () => setZoom(zoom * 1.2);
button("zoom-out").onclick = () => setZoom(zoom / 1.2);
button("fit").onclick = () => {
  zoomMode = "fit";
  fit();
  hidePreview();
  void renderPage();
};
function revokeOutput(refreshBlanks = true) {
  if ($("status").textContent === overlapMessage) $("status").dataset.visible = "false";
  if (outputUrl) {
    URL.revokeObjectURL(outputUrl);
    outputUrl = "";
  }
  document.getElementById("print-frame")?.remove();
  if (printReady) {
    printReady = false;
    const node = $("status");
    if (node.dataset.tone === "info") {
      node.textContent = "";
      node.dataset.tone = "";
      node.dataset.visible = "false";
    }
  }
  syncChrome(refreshBlanks);
}
button("page-png").onclick = async () => {
  if (!doc || busy || $("page").inert) return;
  documentMenu.hidePopover();
  finishText();
  settleField();
  const source = doc, index = pageIndex, snapshot = clone(state);
  busy = true;
  syncChrome();
  status("Creating an image of page " + (index + 1) + "…", false, { persistent: true });
  try {
    const task = loadPdf(await exportDocument(source, snapshot));
    try {
      const page = await (await task.promise).getPage(index + 1);
      const {width, height} = source.viewports[index];
      const scale = Math.min(2, LIMITS.edge / Math.max(width, height), Math.sqrt(LIMITS.pixels / (width * height)));
      const viewport = page.getViewport({scale});
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({canvas, viewport}).promise;
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve));
      if (!blob || doc !== source || JSON.stringify(state) !== JSON.stringify(snapshot))
        throw Error("Couldn’t create the latest page image. Try again. Your edits are still here.");
      const link = document.createElement("a");
      link.download = source.name.replace(/\.pdf$/i, "") + "-page-" + (index + 1) + ".png";
      const url = URL.createObjectURL(blob);
      link.href = url;
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      link.click();
      status("Page " + (index + 1) + " PNG download started. Use Save PDF for the whole document.");
    } finally {
      await task.destroy();
    }
  } catch (error) {
    status(error instanceof Error ? error.message : "Couldn’t save this page. Your edits are still here.", true);
  } finally {
    busy = false;
    syncChrome();
  }
};
async function save(print = false) {
  if (!doc || busy) return;
  finishText();
  (document.activeElement as HTMLElement)?.blur();
  settleField();
  busy = true;
  failed = false;
  syncChrome();
  button("save").disabled = button("print").disabled = true;
  status(
    print
      ? "Creating the completed PDF for printing…"
      : "Creating your completed PDF…",
    false,
    { persistent: true },
  );
  try {
    const exportingDocument = doc,
      snapshot = clone(state),
      bytes = await exportDocument(exportingDocument, snapshot);
    if (
      doc !== exportingDocument ||
      JSON.stringify(state) !== JSON.stringify(snapshot)
    )
      throw Error(
        "Your edits changed while the PDF was being prepared. Save or print again to include the latest changes. Your edits are still here.",
      );
    revokeOutput();
    outputUrl = URL.createObjectURL(
      new Blob([bytes as BlobPart], { type: "application/pdf" }),
    );
    const a = document.createElement("a");
    a.href = outputUrl;
    a.download = doc.name.replace(/\.pdf$/i, "") + "-completed.pdf";
    if (print) {
      const frame = document.createElement("iframe");
      frame.id = "print-frame";
      frame.title = "Completed PDF for printing";
      frame.style.cssText =
        "position:fixed;width:1px;height:1px;right:0;bottom:0;border:0";
      frame.onload = () => {
        try {
          frame.contentWindow?.focus();
          frame.contentWindow?.print();
        } catch {}
      };
      frame.src = outputUrl;
      document.body.append(frame);
      printReady = true;
      dirty = hasUnexportedEdits();
      status(
        "Completed PDF prepared for printing. If no print dialog appears, open it and use your browser’s Print action. Paperwork cannot confirm that a printer produced a page.",
        false,
        {
          persistent: true,
          action: outputUrl
            ? { label: "Open completed PDF to print", href: outputUrl }
            : undefined,
        },
      );
    } else {
      a.click();
      lastSaved = JSON.stringify(snapshot);
      dirty = JSON.stringify(state) !== lastSaved;
      printReady = false;
      status(
        "Download started. You can also open the completed PDF from More.",
      );
    }
  } catch (e) {
    revokeOutput();
    failed = true;
    status(
      e instanceof Error
        ? e.message
        : "The completed PDF could not be saved. Your edits are still here.",
      true,
    );
  } finally {
    busy = false;
    button("save").disabled = button("print").disabled = false;
    syncChrome();
  }
}
button("save").onclick = () => {
  void save();
};
button("print").onclick = () => {
  void save(true);
};
let themeChosen = false;
button("theme").onclick = () => {
  themeChosen = true;
  const dark = document.documentElement.dataset.theme !== "dark";
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  button("theme").setAttribute("aria-pressed", String(dark));
};
const materialKey = "paperwork:control-material";
const materialButton = button("solid-controls");
function setSolidControls(solid: boolean) {
  document.documentElement.dataset.material = solid ? "solid" : "system";
  for (const control of [materialButton, button("start-solid")])
    control.setAttribute("aria-pressed", String(solid));
}
try {
  setSolidControls(localStorage.getItem(materialKey) === "solid");
} catch {
  setSolidControls(false);
}
button("start-solid").onclick = materialButton.onclick = () => {
  const solid = materialButton.getAttribute("aria-pressed") !== "true";
  setSolidControls(solid);
  try {
    localStorage.setItem(materialKey, solid ? "solid" : "system");
  } catch {
    // Storage can be disabled independently of the editor.
  }
};
window.onbeforeunload = (event) => {
  if (dirty || pendingFields?.size || unsavedPages()) {
    event.preventDefault();
    event.returnValue = "";
  }
};
window.addEventListener("keydown", (event) => {
  if ($<HTMLDialogElement>("prepare-reader").open || $<HTMLDialogElement>("reader").open || $<HTMLDialogElement>("organiser").open || $<HTMLDialogElement>("find-dialog").open || pagesDialog.open || fillDialog.open || propertiesDialog.open || reviewDialog.open || drawingDialog.open) {
    if (
      (event.ctrlKey || event.metaKey) &&
      ["s", "p"].includes(event.key.toLowerCase())
    )
      event.preventDefault();
    return;
  }
  if (
    document.querySelector<HTMLDialogElement>("#app-navigation")?.open ||
    (event.target instanceof Element && event.target.closest("#app-navigation"))
  )
    return;
  const target = event.target as HTMLElement,
    editing = /INPUT|TEXTAREA|SELECT/.test(target.tagName);
  if (doc && !editing && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
    event.preventDefault();
    openFind();
    return;
  }
  const shortcuts = $("shortcuts");
  if (event.key === "?" && !editing && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
    shortcuts.togglePopover();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    void save();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "p") {
    event.preventDefault();
    void save(true);
    return;
  }
  if (
    (shortcuts.matches(":popover-open") &&
      (event.key === "Escape" || shortcuts.contains(target))) ||
    (documentMenu.matches(":popover-open") &&
      (event.key === "Escape" || documentMenu.contains(target)))
  )
    return;
  if (editing) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    event.shiftKey ? redo() : undo();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
    event.preventDefault();
    redo();
    return;
  }
  if (event.key === "Escape") {
    if (pickerIsOpen() || signaturePickerOpen) {
      closeSignaturePicker(true);
      return;
    }
    selected = "";
    setTool("select");
    return;
  }
  if (!doc) return;
  if (
    !event.altKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    ["PageUp", "PageDown", "Home", "End"].includes(event.key)
  ) {
    event.preventDefault();
    const index =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? doc.viewports.length - 1
          : pageIndex + (event.key === "PageDown" ? 1 : -1);
    if (index >= 0 && index < doc.viewports.length && index !== pageIndex)
      void changePage(index);
    return;
  }
  const tools: Record<string, string> = {
    v: "select",
    p: "pen",
    e: "eraser",
    t: "text",
    k: "tick",
    c: "circle",
    h: "highlight",
  };
  if (tools[event.key.toLowerCase()] && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
    setTool(tools[event.key.toLowerCase()]);
  }
  if (event.key.toLowerCase() === "s" && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
    if (pickerIsOpen()) closeSignaturePicker(true);
    else openSignaturePicker();
  }
  if ((event.key === "Delete" || event.key === "Backspace") && selected) {
    event.preventDefault();
    removeSelected();
  }
});
let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  if (e.dataTransfer?.types.includes("Files")) {
    e.preventDefault();
    if (document.querySelector("dialog[open]") || busy) return;
    dragDepth++;
    const pdf = Array.from(e.dataTransfer.items).some(
      (item) =>
        item.kind === "file" && (!item.type || item.type === "application/pdf"),
    );
    document.body.dataset.dropHint =
      pdf && tool === "image" && chosenSignature()
        ? "Drop PDF to place your signature on page 1"
        : "Drop a PDF to open it";
  }
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) delete document.body.dataset.dropHint;
});
window.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  delete document.body.dataset.dropHint;
  const file = e.dataTransfer?.files[0];
  if (!file || busy || document.querySelector("dialog[open]:not(#properties-dialog)")) return;
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  const stamp = isPdf && tool === "image" ? chosenSignature() : undefined;
  requestOpen(() => {
    void loadFile(file, stamp);
  });
});
function applyConfiguration(config: ReturnType<typeof validateConfiguration>, initial = false) {
  const mark = document.querySelector<HTMLAnchorElement>(".wordmark")!;
  $("app-title").textContent = config.title;
  mark.title = config.title;
  mark.setAttribute("aria-label", `${config.title} home`);
  document.title =
    config.title + " — Fill, sign and edit PDFs in your browser";
  document.querySelector(".start > p")!.textContent = config.intro;
  if (initial && themeChosen) return;
  document.documentElement.dataset.theme =
    config.theme === "daylight" ? "light" : "dark";
  button("theme").setAttribute(
    "aria-pressed",
    String(config.theme === "midnight"),
  );
}

function enableSettingsPreview() {
  const panel = $("settings-preview");
  const input = $<HTMLInputElement>("preview-config");
  const feedback = $("preview-feedback");
  let revision = 0;
  panel.hidden = false;
  input.onchange = async () => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    const attempt = ++revision;
    try {
      if (file.size > 2048) throw Error("Choose a Paperwork settings file of 2 KB or less.");
      const config = validateConfiguration(JSON.parse(await file.text()));
      if (attempt !== revision) return;
      applyConfiguration(config);
      const action = $("preview-action");
      action.textContent = "Change preview settings";
      $<HTMLDetailsElement>("preview-picker").open = false;
      action.focus();
      feedback.textContent = "Settings applied for this visit.";
    } catch (error) {
      if (attempt !== revision) return;
      feedback.textContent = error instanceof SyntaxError
        ? "Choose the JSON settings file downloaded from App Composer."
        : error instanceof Error ? error.message : "These settings could not be opened.";
    }
  };
  // Keep the preview in this tab when opening the pictured document.
  $<HTMLAnchorElement>("pictured-sample").onclick = (event) => {
    event.preventDefault();
    openSample();
  };
}

async function boot() {
  const revision = openRevision;
  try {
    const response = await fetch("/paperwork.json");
    if (!response.ok) throw Error("configuration unavailable");
    const text = await response.text();
    if (text.length > 2048) throw Error("configuration too large");
    const config = validateConfiguration(JSON.parse(text));
    applyConfiguration(config, true);
  } catch {
    if (revision === openRevision) status("Using the default editor settings.");
  }
  const params = new URLSearchParams(location.search);
  if (params.get("preview") === "settings") enableSettingsPreview();
  if (revision !== openRevision) return;
  const sample = params.get("sample");
  if (sample === "garden" || sample === "completed" || sample === "lab" || sample === "workshop")
    void loadSample(sample);
}
void boot();
