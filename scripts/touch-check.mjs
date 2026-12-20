import { capture } from "./lib/capture.mjs";
import { createRequire } from "node:module";
import { writeFileSync, mkdirSync } from "node:fs";
import assert from "node:assert/strict";
import { createOwnedCleanup } from "./lib/owned-cleanup.mjs";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const output = process.env.PAPERWORK_EVIDENCE || "output/touch";
mkdirSync(output, { recursive: true });

// Track the launch so a signal arriving mid-launch still owns the browser that
// resolves from it. The handlers are installed before launch: Node's default
// SIGINT/SIGTERM/SIGHUP exit skips `finally` and would strand the session.
let browser;
let pendingLaunch;
const teardown = async () => {
  if (pendingLaunch) {
    try {
      browser = await pendingLaunch;
    } catch {
      // A failed launch leaves no browser to close.
    }
    pendingLaunch = undefined;
  }
  if (browser) await browser.close();
  // The validation completion marker belongs to owned teardown. It is written
  // only after the owned browser closes, on normal exit, errors and signals.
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
  const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      acceptDownloads: true,
    }),
    p = await context.newPage(),
    cdp = await context.newCDPSession(p);
  await p.goto(process.env.PAPERWORK_ORIGIN || "http://127.0.0.1:4264");
  await p
    .locator("#pdf-file")
    .setInputFiles(
      "tests/fixtures/paperwork-fixtures/paperwork-lab-interactive-mixed.pdf",
    );
  await p.waitForFunction(
    () => document.querySelector("#page").dataset.rendered === "0",
  );
  await p.locator("#page-number").selectOption({ value: "1" });
  await p.waitForFunction(
    () => document.querySelector("#page").dataset.rendered === "1",
  );
  const touch = (type, points) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map(([x, y, id = 0]) => ({ x, y, id })),
    });
  async function drag(x, y, dx, dy) {
    await touch("touchStart", [[x, y]]);
    for (let i = 1; i <= 12; i++)
      await touch("touchMove", [[x + (dx * i) / 12, y + (dy * i) / 12]]);
    await touch("touchEnd", []);
  }
  await p.locator('button[data-tool="pen"]').tap();
  let b = await p.locator("#page").boundingBox();
  await drag(b.x + 45, b.y + 75, 60, 20);
  assert.equal(await p.locator("#additions [data-object]").count(), 1);
  await p.locator('button[data-tool="select"]').tap();
  // The compact viewport fits the whole page at initial zoom. Make scrolling
  // meaningful before asserting the native Select-pan behavior.
  for (let step = 0; step < 2; step++) {
    await p.locator("#zoom-in").tap();
    await p.waitForFunction(
      () =>
        document.querySelector("#page").getAttribute("aria-busy") === "false",
    );
  }
  assert(
    await p
      .locator("#workspace")
      .evaluate((el) => el.scrollHeight > el.clientHeight + 40),
  );
  await drag(200, 550, 0, -140);
  await p.waitForFunction(
    () => document.querySelector("#workspace").scrollTop > 0,
  );
  assert.equal(await p.locator("#additions [data-object]").count(), 1);
  await p.locator('button[data-tool="pen"]').tap();
  const beforeZoom = Number(
    (await p.locator("#zoom-label").textContent()).replace("%", ""),
  );
  await touch("touchStart", [[120, 380, 0]]);
  await touch("touchStart", [
    [120, 380, 0],
    [240, 380, 1],
  ]);
  await touch("touchMove", [
    [90, 380, 0],
    [270, 380, 1],
  ]);
  await touch("touchEnd", []);
  await p.waitForFunction(
    () => document.querySelector("#page").getAttribute("aria-busy") === "false",
  );
  const afterZoom = Number(
    (await p.locator("#zoom-label").textContent()).replace("%", ""),
  );
  assert(afterZoom > beforeZoom);
  assert.equal(await p.locator("#additions [data-object]").count(), 1);
  await p
    .locator("#signature-file")
    .setInputFiles(
      "tests/fixtures/paperwork-fixtures/demo-signature-transparent.png",
    );
  await p.waitForFunction(
    () => document.querySelector("#page").dataset.tool === "image",
  );
  await p.locator("#workspace").evaluate((el) => (el.scrollTop = 420));
  b = await p.locator("#page").boundingBox();
  const scale = b.width / 595.2756,
    stampX = b.x + 110 * scale,
    stampY = b.y + 620 * scale;
  await touch("touchStart", [[stampX, stampY]]);
  await touch("touchMove", [[stampX + 10, stampY + 5]]);
  const callout = await p.locator("#stamp-callout").boundingBox();
  assert(callout, "Touch drag must show the lifted signature preview");
  assert(
    callout.y + callout.height <= stampY + 8,
    "The signature preview must not be hidden under the finger",
  );
  await capture(p, { path: output + "/signature-touch-callout.png" });
  await touch("touchEnd", []);
  await p.waitForFunction(
    () => document.querySelectorAll('#additions [data-kind="image"]').length === 1,
  );
  await p.locator('button[data-tool="select"]').tap();
  const img = p.locator("#additions image");
  await img.scrollIntoViewIfNeeded();
  let imageBox = await img.boundingBox(),
    x = Number(await img.getAttribute("x"));
  await drag(
    imageBox.x + imageBox.width / 2,
    imageBox.y + imageBox.height / 2,
    15,
    -12,
  );
  assert(Number(await img.getAttribute("x")) > x);
  // Moving a zoomed image can put its corner beyond the viewport. A real
  // resize must start on a visible grip, not at an off-screen CDP coordinate.
  await p.locator("#additions .handle").scrollIntoViewIfNeeded();
  let handle = await p.locator("#additions .handle").boundingBox();
  await p.locator("#workspace").evaluate((el, rect) => {
    el.scrollLeft += Math.max(0, rect.x + rect.width - innerWidth + 24);
  }, handle);
  handle = await p.locator("#additions .handle").boundingBox();
  assert(handle.x >= 0 && handle.x + handle.width <= 390);
  assert(handle.y >= 0 && handle.y + handle.height <= 844);
  const width = Number(await img.getAttribute("width"));
  await drag(handle.x + handle.width / 2, handle.y + handle.height / 2, 20, 5);
  assert(Number(await img.getAttribute("width")) > width);
  const dl = p.waitForEvent("download");
  await p.locator("#save").tap();
  assert.equal(await (await dl).failure(), null, "Touch export completed");
  const result = {
    origin: process.env.PAPERWORK_ORIGIN || "http://127.0.0.1:4264",
    continuous_touch_ink: true,
    select_scroll_without_ink: true,
    two_finger_zoom_without_ink: true,
    signature_touch_preview: true,
    signature_touch_move_resize: true,
    download: true,
    beforeZoom,
    afterZoom,
  };
  writeFileSync(
    output + "/touch-receipt.json",
    JSON.stringify(result, null, 2),
  );
  console.log(result);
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
