import { degrees, PDFDocument, PDFName } from "pdf-lib";
import { LIMITS, openDocument, type OpenDocument } from "./document.ts";

export type Source = Pick<OpenDocument, "pdf" | "name" | "bytes">;
export type Mask = { x: number; y: number; w: number; h: number };
export type Sheet = {
  id: symbol;
  source: Source;
  index: number;
  turn: number;
  masks: Mask[];
};

export function rangeIndexes(value: string, length: number) {
  if (!value.trim()) return Array.from({ length }, (_, i) => i);
  const indexes: number[] = [];
  for (const part of value.split(",")) {
    const match = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(part);
    const first = Number(match?.[1]),
      last = Number(match?.[2] ?? first);
    if (
      !match ||
      first < 1 ||
      last > length ||
      last < first ||
      indexes.length + last - first + 1 > LIMITS.pages
    )
      throw Error(
        "Use page numbers in the list, such as 1, 3-5. Choose up to 100 pages.",
      );
    for (let n = first; n <= last; n++) indexes.push(n - 1);
  }
  return indexes;
}

export async function importFile(file: File): Promise<Source> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (
    !/\.(png|jpe?g)$/i.test(file.name) &&
    !/^image\/(jpeg|png)$/.test(file.type)
  )
    return openDocument(bytes, file.name);
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width * bitmap.height > 32_000_000)
      throw Error("Choose an image under 32 megapixels.");
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 3500 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const pdf = await PDFDocument.create();
    const image = await pdf.embedJpg(await jpeg(canvas, 0.95));
    const ratio = Math.min(0.75, 842 / Math.max(image.width, image.height));
    const { width, height } = image.scale(ratio);
    pdf.addPage([width, height]).drawImage(image, { width, height });
    return await openDocument(await pdf.save(), file.name);
  } finally {
    bitmap.close();
  }
}

async function jpeg(canvas: HTMLCanvasElement, quality: number) {
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", quality),
  );
  if (!blob) throw Error("This image is too large. Try a smaller page.");
  return new Uint8Array(await blob.arrayBuffer());
}

export async function renderSheet(sheet: Sheet, edge: number, density: number) {
  const page = await sheet.source.pdf.getPage(sheet.index + 1);
  const rotation = (page.rotate + sheet.turn) % 360;
  const { width, height } = page.getViewport({ scale: 1, rotation });
  const scale = Math.min(
    density,
    edge / Math.max(width, height),
    Math.sqrt(LIMITS.pixels / (width * height)),
  );
  const viewport = page.getViewport({ scale, rotation });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvas, viewport }).promise;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#000";
  for (const mask of sheet.masks) {
    const left = Math.floor(mask.x * canvas.width),
      top = Math.floor(mask.y * canvas.height);
    ctx.fillRect(
      left,
      top,
      Math.ceil((mask.x + mask.w) * canvas.width) - left,
      Math.ceil((mask.y + mask.h) * canvas.height) - top,
    );
  }
  return { canvas, width, height };
}

export async function makeCopy(
  sheets: Sheet[],
  compact: boolean,
  progress: (n: number) => void,
  masked: boolean,
) {
  const output = await PDFDocument.create();
  // Never import source objects or text into a copy with redactions.
  const raster = compact || masked || sheets.some((s) => s.masks.length);
  // Each occurrence gets its own page reference, including repeated ranges.
  sheets = sheets.map((sheet) => ({ ...sheet }));
  const pages = new Map<Sheet, import("pdf-lib").PDFPage>();
  if (!raster) {
    for (const source of new Set(sheets.map((s) => s.source))) {
      const pdf = await PDFDocument.load(source.bytes, {
        updateMetadata: false,
      });
      // Widget appearances, links and other annotations can refer back to
      // omitted pages. Render those pages as they appear in the viewer.
      const plain = sheets.filter(
        (s) =>
          s.source === source && !pdf.getPage(s.index).node.Annots()?.size(),
      );
      for (const p of pdf.getPages()) {
        for (const key of [
          "AA",
          "Annots",
          "B",
          "PresSteps",
          "Metadata",
          "PieceInfo",
        ])
          p.node.delete(PDFName.of(key));
      }
      const copied = await output.copyPages(
        pdf,
        plain.map((s) => s.index),
      );
      plain.forEach((s, i) => pages.set(s, copied[i]));
    }
  }
  let total = 0;
  for (const [i, sheet] of sheets.entries()) {
    progress(i + 1);
    const page = pages.get(sheet);
    if (page) {
      page.setRotation(degrees((page.getRotation().angle + sheet.turn) % 360));
      output.addPage(page);
    } else {
      const { canvas, width, height } = await renderSheet(
        sheet,
        compact ? 1600 : 3600,
        compact ? 1.45 : 2.5,
      );
      const image = await jpeg(canvas, compact ? 0.72 : 0.95);
      canvas.width = canvas.height = 0;
      total += image.length;
      if (total > LIMITS.bytes)
        throw Error(
          "This copy exceeds 30 MB. Choose fewer pages or use Compact.",
        );
      const embedded = await output.embedJpg(image);
      output.addPage([width, height]).drawImage(embedded, { width, height });
    }
  }
  const bytes = await output.save();
  if (bytes.length > LIMITS.bytes)
    throw Error("This copy exceeds 30 MB. Choose fewer pages or use Compact.");
  if ((await PDFDocument.load(bytes)).getPageCount() !== sheets.length)
    throw Error("Couldn’t verify the page count. Try a smaller range.");
  return bytes;
}
