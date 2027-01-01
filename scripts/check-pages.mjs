import { capture } from "./lib/capture.mjs";
import { withCheckBrowser } from "./lib/check-browser.mjs";
import { execFileSync } from "node:child_process";
import { chromium, webkit } from "playwright";
import { PDFDocument } from "pdf-lib";
import { mkdirSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
const base = process.argv[2] || "http://127.0.0.1:4264/";
const out = "output/page-tools";
mkdirSync(out, { recursive: true });
const pack = "tests/fixtures/paperwork-fixtures/";
const original = pack + "paperwork-lab-interactive-mixed.pdf";
const plain = await PDFDocument.create();
plain
  .addPage([400, 600])
  .drawText("Fictional private name", { x: 30, y: 520, size: 20 });
plain
  .addPage([400, 600])
  .drawText("Keep this page", { x: 30, y: 520, size: 20 });
const extra = {
  name: "extra.pdf",
  mimeType: "application/pdf",
  buffer: Buffer.from(await plain.save()),
};
for (const [engine, width] of [
  [chromium, 1380],
  [webkit, 390],
  [chromium, 320],
]) {
  const mobile = width < 700;
  await withCheckBrowser(engine, async (browser) => {
    const page = await browser.newPage({
      viewport: { width, height: mobile ? 800 : 900 },
      hasTouch: mobile,
      isMobile: mobile,
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(7000);
    const click = (id) => (mobile ? page.tap(id) : page.click(id));
    const shot = (name) =>
      capture(page, { path: out + "/" + width + "-" + name + ".png" });
    const downloads = new Map();
    const download = async (name, control = "#sheet-save") => {
      const [file] = await Promise.all([
        page.waitForEvent("download"),
        click(control),
      ]);
      assert.match(file.suggestedFilename(), /[.]pdf$/i, name);
      const path = await file.path();
      downloads.set(name, path);
      return PDFDocument.load(readFileSync(path));
    };
    await page.goto(base);
    await shot("start");
    await page.setInputFiles("#pdf-file", original);
    await page.waitForSelector('#page[data-rendered="0"]');
    await page.fill('[data-field="full_name"]', "Page Tester");
    await click("#more-actions");
    await click("#copy-text");
    await page.waitForSelector("#original-text span");
    assert.match(await page.innerText("#original-text"), /PAPERWORK/);
    await page
      .locator("#original-text span")
      .first()
      .evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
    await shot("copy");
    await click("#highlight-copy");
    await page.waitForSelector('#additions [data-kind="ink"]', {
      state: "attached",
    });
    await click("#exit-copy");
    await click('[data-tool="pen"]');
    await page.selectOption("#pen-shape", "arrow");
    const box = await page.locator("#page").boundingBox();
    await page.mouse.move(box.x + box.width * 0.1, box.y + 80);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + 130, { steps: 10 });
    await page.mouse.up();
    await shot("arrow");
    assert.equal(
      await page
        .locator('#additions [data-kind="ink"] polyline:first-child')
        .last()
        .evaluate((el) => el.points.length),
      5,
    );
    await click('[data-tool="select"]');
    await shot("editor");
    await click("#organise");
    await page.waitForSelector("#sheet-grid canvas");
    await click("#sheet-grid button:nth-child(2)");
    await click("#range-pick");
    assert.equal(await page.inputValue("#sheet-range"), "2");
    await click("#range-pick");
    assert.equal(await page.inputValue("#sheet-range"), "");
    await page.fill("#sheet-range", "2");
    await click("#turn-page");
    assert.equal(await page.inputValue("#sheet-range"), "2");
    await click("#sheet-undo");
    await click("#sheet-grid button:nth-child(2)");
    await page.selectOption("#move-page", "0");
    assert.equal(await page.inputValue("#sheet-range"), "1");
    await click("#remove-page");
    await click("#sheet-save");
    await page.getByText(/chosen page was removed/).waitFor();
    await click("#sheet-undo");
    await click("#sheet-undo");
    assert.equal(await page.inputValue("#sheet-range"), "2");
    await page.fill("#sheet-range", "");
    await page.setInputFiles("#extra-files", extra);
    await page.waitForFunction(
      () => document.querySelectorAll("#sheet-grid button").length === 6,
    );
    await click("#turn-page");
    await page.selectOption("#move-page", "0");
    await click("#duplicate-page");
    await click("#remove-page");
    await click("#sheet-undo");
    assert.equal(await page.locator("#sheet-grid button").count(), 7);
    await click("#sheet-redo");
    await page.waitForSelector("#sheet-grid canvas");
    await shot("pages");
    assert(
      await page.evaluate(() =>
        [...document.querySelectorAll("#sheet-grid button")].every(
          (b) => b.scrollHeight <= b.clientHeight + 1,
        ),
      ),
    );
    await page.setInputFiles("#extra-files", {
      name: "broken.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("bad"),
    });
    await page.waitForFunction(() =>
      document.querySelector("#sheet-status").textContent.includes("recognise"),
    );
    assert.equal(await page.locator("#sheet-grid button").count(), 6);
    assert.equal(
      await page.evaluate(
        () =>
          document.querySelector("#organiser").scrollWidth <=
          document.querySelector("#organiser").clientWidth,
      ),
      true,
    );
    await page.fill("#sheet-range", "9");
    await click("#sheet-save");
    await page.getByText(/Use page numbers/).waitFor();
    await page.fill("#sheet-range", "1-2, 6");
    await click("#sheet-preview");
    await page.waitForSelector("#copy-stage canvas");
    await click("#copy-next");
    await page.waitForSelector("#copy-stage canvas");
    assert.equal(await page.inputValue("#copy-position"), "1");
    await click("#copy-zoom");
    await shot("zoom");
    await click("#copy-prev");
    await page.waitForSelector("#copy-stage canvas");
    assert.equal(
      await page.getAttribute("#copy-zoom", "aria-pressed"),
      "false",
    );
    await shot("preview");
    const copy = await download("extract", "#copy-download");
    assert.equal(copy.getPageCount(), 3);
    assert.equal(copy.getPage(0).getRotation().angle, 90);
    await page.fill("#sheet-range", "1,1");
    const repeat = await download("repeated");
    assert.equal(repeat.getPageCount(), 2);
    assert.deepEqual(
      repeat.getPages().map((p) => p.getRotation().angle),
      [90, 90],
    );
    await page.fill("#sheet-range", "1");
    await page.selectOption("#sheet-format", "compact");
    assert.equal((await download("compact")).getPageCount(), 1);
    await page.selectOption("#sheet-format", "standard");
    await click("#sheet-grid button:first-child");
    await click("#duplicate-page");
    await click("#sheet-grid button:first-child");
    await click("#mask-page");
    await page.waitForSelector("#mask-stage canvas");
    const rect = await page.locator("#mask-stage canvas").boundingBox();
    await page.mouse.move(
      rect.x + rect.width * 0.78,
      rect.y + rect.height * 0.03,
    );
    await page.mouse.down();
    await page.mouse.move(
      rect.x + rect.width * 0.97,
      rect.y + rect.height * 0.88,
      { steps: 6 },
    );
    await page.mouse.up();
    await shot("mask");
    await click("#mask-apply");
    assert.equal(await page.inputValue("#sheet-range"), "1");
    await page.fill("#sheet-range", "1,2");
    await click("#sheet-save");
    await page.getByText(/Uncovered duplicates/).waitFor();
    await click("#copy-back");
    await page.fill("#sheet-range", "7");
    await click("#sheet-save");
    await page.getByText(/leaves out all redacted pages/).waitFor();
    await click("#copy-back");
    await page.fill("#sheet-range", "1, 7");
    await click("#sheet-save");
    await page.waitForSelector("#copy-stage canvas");
    await shot("review");
    assert.equal(
      (await download("redacted", "#copy-download")).getPageCount(),
      2,
    );
    await click("#organiser-close");
    await click("#discard-sheet");
    assert.equal(
      await page.inputValue('[data-field="full_name"]'),
      "Page Tester",
    );
    assert.deepEqual(errors, []);
    await page.goto(base + "?new=1", { waitUntil: "domcontentloaded" });
    await click("#start-pages");
    await page.setInputFiles("#extra-files", [
      "public/artwork/garden-boxes.png",
      original,
    ]);
    await page.waitForFunction(
      () => document.querySelectorAll("#sheet-grid button").length === 5,
    );
    assert.equal((await download("combined")).getPageCount(), 5);
    await click("#organiser-close");
    assert.deepEqual(errors, []);
    // The browser owns the temporary downloads. Verify before it closes.
    if (process.env.PAPERWORK_PYTHON) {
      execFileSync(
        process.env.PAPERWORK_PYTHON,
        [
          "scripts/verify-pages.py",
          String(width),
          ...["extract", "redacted", "combined", "compact"].map((name) =>
            downloads.get(name),
          ),
        ],
        { stdio: "inherit", timeout: 30_000 },
      );
    }
    console.log(width, "passed");
  });
}
