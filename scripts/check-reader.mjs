import { capture } from "./lib/capture.mjs";
import { withCheckBrowser } from "./lib/check-browser.mjs";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync } from "node:fs";
import { chromium, webkit } from "playwright";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import { PNG } from "pngjs";

const base = process.argv[2] ?? "http://127.0.0.1:4264/";
const out = "output/reader";
mkdirSync(out, { recursive: true });
const doc = await PDFDocument.load(
  readFileSync(
    "tests/fixtures/paperwork-fixtures/paperwork-lab-interactive-mixed.pdf",
  ),
);
const ctx = doc.context;
const outline = ctx.obj({ Type: "Outlines", Count: 1 });
const root = ctx.register(outline);
const item = ctx.register(
  ctx.obj({
    Title: PDFString.of("Mixed form"),
    Parent: root,
    Dest: [doc.getPage(1).ref, "Fit"],
  }),
);
outline.set(PDFName.of("First"), item);
outline.set(PDFName.of("Last"), item);
doc.catalog.set(PDFName.of("Outlines"), root);
const buffer = Buffer.from(await doc.save());

for (const engine of [chromium, webkit]) {
  const phone = engine === webkit;
  await withCheckBrowser(engine, async (browser) => {
    const page = await browser.newPage({
      viewport: { width: phone ? 390 : 1320, height: 844 },
      isMobile: phone,
      hasTouch: phone,
    });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(base);
    const click = (selector) =>
      phone ? page.tap(selector) : page.click(selector);
    const more = async (selector) => {
      await click("#more-actions");
      await click(selector);
    };
    await page.locator("#pdf-file").setInputFiles({
      name: "reader.pdf",
      mimeType: "application/pdf",
      buffer,
    });
    await page.waitForSelector('#page[data-rendered="0"]');
    const name = page.locator('[data-field="full_name"]');
    await name.fill("Fictional reader");
    await click("#read");
    await page.waitForSelector('#reading-pages [data-page="1"] canvas');
    await page.waitForSelector(
      '#reading-pages [data-page="1"] .reading-text span',
    );
    if (!phone) {
      await page.waitForSelector("#reading-rail canvas");
      await click('#reading-rail button[value="1"]');
    } else await page.selectOption("#reading-position", "1");
    await page.waitForSelector('#reading-pages [data-page="2"] canvas');
    await capture(page, { path: out + "/" + engine.name() + "-read.png" });
    await click("#reading-plus");
    await page.waitForSelector('#reading-pages [data-page="2"] canvas');
    assert.equal(await page.innerText("#reading-fit"), "125%");
    await click("#reading-fit");
    await click("#reading-find");
    await page.fill("#find-input", "rotation-check-731");
    await click("#find-list button");
    await page.waitForSelector(
      '#reading-pages [data-page="3"] .reading-hit span',
    );
    await page.waitForSelector('#reading-pages [data-page="3"] canvas');
    assert.equal(await page.inputValue("#reading-position"), "2");
    await click("#reading-edit");
    await page.waitForSelector('#page[data-rendered="2"]');
    await page.selectOption("#page-number", "0");
    await page.waitForSelector('#page[data-rendered="0"]');
    assert.equal(await name.inputValue(), "Fictional reader");
    await click(phone ? "#undo-mobile" : "#undo");
    assert.equal(await name.inputValue(), "Jordan Example");
    await click("#read");
    await page.waitForSelector("#reading-pages canvas");
    await page.locator("#reading-pages").evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await page.waitForFunction(
      () => document.querySelector("#reading-position").value === "3",
    );
    await click("#reading-close");
    assert.equal(await page.inputValue("#page-number"), "0");
    assert.equal(await page.locator("#reader canvas").count(), 0);
    if (phone) await more("#find");
    else await page.keyboard.press("Control+f");
    await page.fill("#find-input", "");
    await page.getByText("Page 2 · Mixed form").click();
    await page.waitForSelector('#page[data-rendered="1"]');
    await more("#find");
    await click("#read-page");
    await page.waitForSelector("#find-list div");
    assert.match(await page.innerText("#find-list"), /NO MODE HOPPING/);
    await page.fill("#find-input", "draw an x");
    await page.waitForSelector("#find-list mark");
    await page.waitForFunction(() =>
      document.querySelector("#find-count").textContent.includes("3 matches"),
    );
    await capture(page, { path: out + "/" + engine.name() + ".png" });
    await click("#find-list button:first-child");
    await page.waitForSelector("#find-layer span");
    assert.equal(await page.inputValue("#page-number"), "2");
    await capture(page, { path: out + "/" + engine.name() + "-hit.png" });
    await click("#next");
    await page.waitForSelector('#page[data-rendered="3"]');
    assert.equal(await page.locator("#find-layer span").count(), 0);
    await more("#find");
    await click("#read-page");
    await page.getByText("This page has no searchable text.").waitFor();
    await click("#find-close");
    await page.selectOption("#page-number", "0");
    await page.waitForSelector('#page[data-rendered="0"]');
    const png = async () => {
      const pending = page.waitForEvent("download");
      await more("#page-png");
      const download = await pending;
      assert.equal(download.suggestedFilename(), "reader-page-1.png");
      return PNG.sync.read(readFileSync(await download.path()));
    };
    const original = await png();
    await page.fill('[data-field="full_name"]', "Fictional reader");
    const edited = await png();
    assert.equal(original.width, edited.width);
    assert.ok(!edited.data.equals(original.data));
    assert.match(await page.innerText("body"), /Changes not downloaded/);
    const long = await PDFDocument.create();
    for (let i = 1; i <= 100; i++)
      long.addPage([600, i === 50 ? 200 : 850]).drawText("Sheet " + i);
    await click(phone ? "#undo-mobile" : "#undo");
    await page.locator("#pdf-file").setInputFiles({
      name: "long.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(await long.save()),
    });
    await page.waitForFunction(
      () => document.querySelector("#filename").textContent === "long.pdf",
    );
    await click("#read");
    await page.waitForSelector("#reading-pages canvas");
    for (const index of [99, 8, 72, 49]) {
      await page.selectOption("#reading-position", String(index));
    }
    await page.waitForSelector('#reading-pages [data-page="50"] canvas');
    assert.equal(await page.inputValue("#reading-position"), "49");
    assert((await page.locator("#reading-pages canvas").count()) < 8);
    await click("#reading-edit");
    await page.waitForSelector('#page[data-rendered="49"]');
    // Refine a query after the first page has left the geometry cache.
    await more("#find");
    await page.fill("#find-input", "No such sheet");
    await page.waitForFunction(() =>
      document.querySelector("#find-count").textContent === "No matches.",
    );
    await page.fill("#find-input", "sheet   25");
    await page.waitForFunction(() =>
      document.querySelector("#find-count").textContent === "1 match",
    );
    await click("#find-list button");
    await page.waitForSelector('#page[data-rendered="24"]');
    await page.waitForSelector("#find-layer span");
    assert.deepEqual(errors, []);
    console.log(engine.name(), "passed");
  });
}
