import { chromium, webkit } from "playwright";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import { withCheckBrowser } from "./lib/check-browser.mjs";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
const base = process.argv[2] ?? "http://127.0.0.1:4264/";
const out = "output/read-only";
mkdirSync(out, { recursive: true });
const long = await PDFDocument.create();
for (let i = 1; i <= 500; i++) long.addPage([600, i % 12 === 1 ? 225 : 850]).drawText("Example section " + i);
const large = Buffer.from(await long.save());
long.addPage();
const over = Buffer.from(await long.save());
// Structural guard only. This fixture has no genuine certificate.
const signed = await PDFDocument.create();
signed.addPage().drawText("Example signed form");
const ctx = signed.context;
const field = ctx.register(
  ctx.obj({ FT: "Sig", T: PDFString.of("Example"), V: { Type: "Sig" } }),
);
signed.catalog.set(PDFName.of("AcroForm"), ctx.obj({ Fields: [field] }));
const signature = Buffer.from(await signed.save());
for (const engine of [chromium, webkit]) {
  const phone = engine === webkit;
  await withCheckBrowser(engine, async (browser) => {
    const page = await browser.newPage({
      viewport: { width: phone ? 390 : 1280, height: 844 },
      isMobile: phone,
      hasTouch: phone,
    });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base + "?sample=lab");
    const field = page.locator('[data-field="full_name"]');
    await field.fill("Keep this draft");
    const set = (buffer) =>
      page.setInputFiles(
        "#pdf-file",
        buffer
          ? { name: "example.pdf", mimeType: "application/pdf", buffer }
          : "tests/fixtures/paperwork-fixtures/negative-password-protected.pdf",
      );
    const check = async () => {
      await page.waitForSelector("#reading-pages canvas");
      assert.equal(await page.isVisible("#reading-edit"), false);
      assert.equal(
        await page.evaluate(
          () => document.querySelector("#reader").scrollWidth <= innerWidth,
        ),
        true,
      );
    };
    const close = async () => {
      await page.click("#reading-close");
      assert.equal(await field.inputValue(), "Keep this draft");
    };
    await set();
    await page.waitForSelector("#pdf-password");
    await page.screenshot({ path: out + "/" + engine.name() + "-prompt.png" });
    await page.fill("#pdf-password", "incorrect");
    await page.press("#pdf-password", "Enter");
    await page.getByText(/didn’t work/).waitFor();
    await page.click("#prepare-cancel");
    await page.waitForSelector("#prepare-reader", { state: "hidden" });
    await set();
    await page.fill("#pdf-password", "paperwork-demo-only");
    await page.click("#pdf-unlock button");
    await check();
    assert.equal(await page.inputValue("#pdf-password"), "");
    await close();
    await set(signature);
    await check();
    assert.match(await page.innerText("#reading-notice"), /certificate/);
    await close();
    await set(large);
    await check();
    if (!phone) {
      const list = page.locator("#reading-rail");
      const first = list.locator('button[value="0"] canvas');
      const initial = await first.evaluate((canvas) => canvas.toDataURL());
      for (let i = 1; i <= 32; i++) {
        const button = list.locator('button[value="' + i * 10 + '"]');
        await button.scrollIntoViewIfNeeded();
        await button.locator("canvas").waitFor();
      }
      assert((await list.locator("canvas").count()) <= 24);
      assert.equal(await first.count(), 0);
      await list.evaluate((rail) => { rail.scrollTop = 0; });
      assert.equal(await first.evaluate((canvas) => canvas.toDataURL()), initial);
    }
    await page.click("#reading-find");
    await page.fill("#find-input", "section 500");
    await page.click("#find-list button");
    await page.waitForSelector('#reading-pages [data-page="500"] canvas');
    assert.equal(await page.inputValue("#reading-position"), "499");
    assert((await page.locator("#reading-pages canvas").count()) < 8);
    // Cross short and tall pages in both directions using ordinary scrolling.
    await page.click("#reading-plus");
    for (const target of [249, 72, 398, 2]) {
      await page.evaluate((number) => {
        const root = document.querySelector("#reading-pages");
        const sheet = root.querySelector('[data-page="' + number + '"]');
        root.scrollTop = sheet.offsetTop - 12;
      }, target);
      await page.waitForSelector('#reading-pages [data-page="' + target + '"] canvas');
      await page.waitForFunction(
        (number) => document.querySelector("#reading-position").value === String(number - 1),
        target,
      );
      assert((await page.locator("#reading-pages canvas").count()) < 8);
    }
    await page.screenshot({ path: out + "/" + engine.name() + ".png" });
    await close();
    await set(over);
    await page.waitForFunction(() =>
      document.querySelector("#status").textContent.includes("500 pages"),
    );
    await page.click("#read");
    await page.waitForSelector("#reading-pages canvas");
    await page.click("#reading-edit");
    assert.equal(await field.inputValue(), "Keep this draft");
    assert.deepEqual(errors, []);
    console.log(engine.name(), "read-only passed");
  });
}
