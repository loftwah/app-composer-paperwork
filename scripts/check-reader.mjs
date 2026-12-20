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
    if (phone) await more("#find");
    else await page.keyboard.press("Control+f");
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
    assert.deepEqual(errors, []);
    console.log(engine.name(), "passed");
  });
}
