import { capture } from "./lib/capture.mjs";
import { PDFDocument, degrees } from "pdf-lib";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createOwnedCleanup } from "./lib/owned-cleanup.mjs";

const output = process.env.PAPERWORK_EVIDENCE || "output/rotated-fields";
mkdirSync(output, { recursive: true });

// Track the launch so a signal arriving mid-launch still owns the browser that
// resolves from it. Handlers are installed before launch: Node's default
// SIGINT/SIGTERM/SIGHUP exit skips `finally` and would strand the browser and the
// browser downloads associated with the run.
let browser;
let pendingLaunch;
const teardown = async () => {
  const failures = [];
  if (pendingLaunch) {
    try {
      browser = await pendingLaunch;
    } catch {
      // A failed launch leaves no browser. Preserve its original error.
    }
    pendingLaunch = undefined;
  }
  if (browser) {
    try {
      await browser.close();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length)
    throw new AggregateError(failures, "Rotated-fields cleanup failed");
  // The validation completion marker is written only after the owned browser
  // closed on normal exit, errors and signals.
  if (process.env.LOFTWAH_VALIDATION_COMPLETION)
    writeFileSync(
      process.env.LOFTWAH_VALIDATION_COMPLETION,
      JSON.stringify({
        version: 1,
        generation: process.env.LOFTWAH_VALIDATION_GENERATION,
        cleanup: "complete",
      }),
    );
};
const owned = createOwnedCleanup(teardown);
owned.install();

try {
  pendingLaunch = chromium.launch({
    args: ["--mute-audio"],
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM }
      : { channel: "chrome" }),
    // This module owns SIGINT/SIGTERM/SIGHUP teardown; Playwright's default handlers
    // would close the browser and exit before our cleanup ran.
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
  browser = await pendingLaunch;
  pendingLaunch = undefined;
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
  });
  await page.goto(process.env.PAPERWORK_ORIGIN || "http://127.0.0.1:4264");
  for (const angle of [90, 270]) {
    const source = await PDFDocument.load(
      readFileSync(
        "tests/fixtures/paperwork-fixtures/paperwork-lab-interactive-mixed.pdf",
      ),
    );
    const sheet = source.getPage(0);
    const repeat = source.getForm().createTextField("repeat");
    for (const x of [50, 280])
      repeat.addToPage(sheet, { x, y: 35, width: 180, height: 18 });
    sheet.setRotation(degrees(angle));
    // Playwright accepts a buffer directly. No temporary variant can be
    // stranded by an abrupt process exit while the user is testing a PDF.
    const bytes = await source.save();
    const task = getDocument({ data: bytes.slice() });
    let viewport;
    try {
      const pdf = await task.promise;
      viewport = (await pdf.getPage(1)).getViewport({ scale: 1 });
    } finally {
      await task.destroy();
    }
    await page.locator("#pdf-file").setInputFiles({
      name: `widgets-${angle}.pdf`,
      mimeType: "application/pdf",
      buffer: Buffer.from(bytes),
    });
    await page.waitForFunction(name =>
      document.querySelector('#filename').textContent === name &&
      document.querySelector('#page').getAttribute('aria-busy') === 'false' &&
      document.querySelectorAll('[data-field]').length > 8,
      `widgets-${angle}.pdf`,
    );
    const pageBox = await page.locator("#page").boundingBox(),
      scale = pageBox.width / viewport.width;
    await capture(page, { path: `${output}/page-${angle}.png` });
    for (const field of source.getForm().getFields())
      for (const [index, widget] of field.acroField.getWidgets().entries()) {
        if (field.getName() === "case_note") continue;
        const r = widget.getRectangle(),
          a = viewport.convertToViewportPoint(r.x, r.y),
          b = viewport.convertToViewportPoint(r.x + r.width, r.y + r.height),
          box = await page
            .locator(`[data-field="${field.getName()}"]`)
            .nth(index)
            .boundingBox();
        const expected = {
          x: pageBox.x + Math.min(a[0], b[0]) * scale,
          y: pageBox.y + Math.min(a[1], b[1]) * scale,
          width: Math.abs(a[0] - b[0]) * scale,
          height: Math.abs(a[1] - b[1]) * scale,
        };
        for (const key of ["x", "y", "width", "height"])
          assert(
            Math.abs(box[key] - expected[key]) < 1.1,
            `${angle}° ${field.getName()} ${key}: ${box[key]} expected ${expected[key]}`,
          );
      }
    await page.locator('[data-field="full_name"]').fill("Alex Rotated Example");
    await page.locator("#fill-form").click();
    await page.locator("#fill-list").getByLabel(/contact email/i).fill("angle@example.invalid");
    await page.locator("#fill-apply").click();
    const names = page.locator('[data-field="repeat"]');
    assert.equal(await names.count(), 2);
    await names.first().fill("Alex Rotated Example");
    assert.equal(await names.last().inputValue(), "Alex Rotated Example");
    await page.locator("#page").focus();
    for (const key of ["c", "Enter", "k", "Enter", "Escape"])
      await page.keyboard.press(key);
    const circle = page.locator('[data-kind="circle"]');
    assert.equal(await circle.count(), 1);
    await circle.focus();
    await page.keyboard.press("Tab");
    assert.equal(await page.locator(".selection-outline").count(), 0);
    assert.equal(await page.locator("[data-kind=tick]:focus").count(), 1);
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Space");
    const bounds = () => page.locator(".selection-outline").getAttribute("data-page-space")
      .then(JSON.parse);
    const centre = () => circle.locator("circle").evaluate((mark) => ({
      x: Number(mark.getAttribute("cx")),
      y: Number(mark.getAttribute("cy")),
    }));
    const initial = await bounds();
    const start = await centre();
    await page.keyboard.press("Shift+ArrowRight");
    assert.equal((await bounds()).x, initial.x + 10);
    const moved = { x: start.x + 10, y: start.y };
    assert.deepEqual(await centre(), moved);
    await page.locator("#undo").click();
    assert.deepEqual(await centre(), start);
    await page.locator("#redo").click();
    assert.deepEqual(await centre(), moved);
    await circle.focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("=");
    assert.ok((await bounds()).w > initial.w);
    const finalCentre = await centre();
    console.log(angle, "rotated circle before export", finalCentre);
    await page.keyboard.press("Tab");
    assert.equal(await page.locator(".handle:focus").count(), 1);
    await page.keyboard.press("Tab");
    assert.equal(await page.locator("[data-kind=tick]:focus").count(), 1);
    await page
      .locator('[data-field="delivery_window"]')
      .selectOption("Evening");
    await page.locator("#undo").click();
    await page.locator("#redo").click();
    await page.locator("#more-actions").click();
    await page.locator("#browse-pages").click();
    const pages = page.locator("#pages-list button");
    await pages.first().locator("canvas").waitFor();
    assert.match(await pages.first().innerText(),/2 marks/);
    await pages.last().click();
    await page.locator('#page[data-rendered="3"]').waitFor();
    await page.locator("#more-actions").click();
    await page.locator("#browse-pages").click();
    await pages.first().click();
    await page.locator('#page[data-rendered="0"]').waitFor();
    assert.equal(await page.locator('[data-kind="tick"]').count(), 1);
    assert.equal(await circle.count(), 1);
    await page.locator("#review").click();
    await page.locator("#review-search").fill("overlaps");
    assert.equal(await page.locator("#review-list button:visible").count(), 0,
      angle + "° keyboard marks overlap a field after moving and resizing");
    await page.locator("#review-close").click();
    const promise = page.waitForEvent("download");
    await page.locator("#save").click();
    const download = await promise;
    const completed = await download.path();
    const saved = await PDFDocument.load(readFileSync(completed));
    assert.equal(saved.getForm().getTextField("repeat").getText(), "Alex Rotated Example");
    assert.equal(saved.getPage(0).getRotation().angle, angle);
    assert.equal(saved.getForm().getTextField("contact_email").getText(),"angle@example.invalid");
    if (process.env.PAPERWORK_RETAIN_ROTATED === "1") writeFileSync(path.join(output, "rotated-"+angle+".pdf"),readFileSync(completed));
    assert.equal(
      saved.getForm().getTextField("full_name").getText(),
      "Alex Rotated Example",
    );
    assert.deepEqual(
      saved.getForm().getDropdown("delivery_window").getSelected(),
      ["Evening"],
    );
  }
  writeFileSync(
    path.join(output, "receipt.json"),
    JSON.stringify({
      rotations: [90, 270],
      all_native_widget_bounds: "pass",
      repeated_text_widgets: "pass",
      keyboard_mark_placement_and_traversal: "pass",
      rotated_mark_move_undo_redo: "pass",
      page_preview_jump_and_return: "pass",
      actual_saved_values: "pass",
    }),
  );
  console.log("90° and 270° native widget bounds and actual downloads pass.");
} finally {
  // Normal completion and thrown errors drain the same bounded teardown the
  // signal handler uses. Keep the listeners installed until it settles so a
  // signal during cleanup cannot restore Node's immediate default exit.
  try {
    await owned.clean();
  } finally {
    owned.uninstall();
  }
}
