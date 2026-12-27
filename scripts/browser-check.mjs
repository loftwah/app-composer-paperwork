import { capture } from "./lib/capture.mjs";
import { sharePath } from "./seo.mjs";
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import { createOwnedCleanup, withTimeout } from "./lib/owned-cleanup.mjs";
const require = createRequire(import.meta.url);
const { chromium, webkit } = require(
  process.env.PLAYWRIGHT_MODULE || "playwright",
);
const output = path.resolve(
  process.env.PAPERWORK_EVIDENCE || "output/acceptance",
);
mkdirSync(output, { recursive: true });
const fixture = path.resolve("tests/fixtures/paperwork-fixtures"),
  file = fixture + "/paperwork-lab-interactive-mixed.pdf";
const expected = JSON.parse(
  readFileSync(fixture + "/expected-fields-example.json", "utf8"),
);
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".bcmap": "application/octet-stream",
  ".json": "application/json",
};
const server = createServer((req, res) => {
  let name = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  if (name === "/") name = "/index.html";
  const file = path.resolve("dist", "." + name);
  if (!file.startsWith(path.resolve("dist") + path.sep) || !existsSync(file)) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.setHeader(
    "Content-Type",
    types[path.extname(file)] || "application/octet-stream",
  );
  res.setHeader(
    "Content-Security-Policy",
    readFileSync("public/_headers", "utf8")
      .split("\n")
      .find((x) => x.includes("Content-Security-Policy"))
      .split("Content-Security-Policy: ")[1],
  );
  res.end(readFileSync(file));
});
const browsers = [];
const launches = new Set();
let activePage;
const receipt = {
  checks: {},
  known_limitations: [
    "Physical iPhone, real printer dialog and unfamiliar human acceptance not exercised.",
    "The supplied corpus has no genuine XFA or certificate-signed fixture.",
  ],
};
// Track launches so a signal during launch still owns the resulting browser.
async function launchBrowser(launcher, options) {
  const pending = launcher.launch(options);
  launches.add(pending);
  try {
    const browser = await pending;
    browsers.push(browser);
    return browser;
  } finally {
    launches.delete(pending);
  }
}
const teardown = async () => {
  const failures = [];
  // Every owned resource is attempted even when an earlier step fails, so one
  // broken close cannot strand a browser, the listener or validation evidence.
  const attempt = async (step) => {
    try {
      await step();
    } catch (error) {
      failures.push(error);
      (receipt.cleanupFailures ??= []).push(String(error));
    }
  };
  // A signal can arrive while a browser is still launching. Settle that launch
  // first so its profile is owned before the close steps run.
  for (const pending of [...launches]) await attempt(() => pending);
  for (const browser of browsers) await attempt(() => browser.close());
  await attempt(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) =>
          error && error.code !== "ERR_SERVER_NOT_RUNNING"
            ? reject(error)
            : resolve(),
        );
        // Chrome keeps sockets alive; waiting for them would block teardown
        // when a browser could not be closed.
        server.closeAllConnections?.();
      }),
  );
  // Receipt and validation completion belong to owned teardown so they are
  // written on normal exit, thrown errors and signals alike.
  await attempt(() =>
    writeFileSync(output + "/receipt.json", JSON.stringify(receipt, null, 2)),
  );
  if (failures.length) {
    throw new AggregateError(failures, "Browser-check cleanup failed");
  }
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
const owned = createOwnedCleanup(teardown, {
  onInterrupt: (signal) => {
    receipt.interrupted = signal;
  },
});
owned.install();
// The local launcher is app-owned markup plus a reviewed shared controller. Check
// the actual Apps menu on the real page: the LDraw app and its guide, its local
// tile, its destination and the documented keyboard paths, without navigating.
async function checkLdrawAppsMenu(page, label, open) {
  const dialog = page.locator("#app-navigation");
  const search = dialog.locator('input[type="search"]');
  await open();
  assert.equal(
    await dialog.evaluate((el) => el.open),
    true,
    label + ": the Apps menu opens",
  );
  assert(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth && el.scrollLeft===0));
  assert.equal(await dialog.locator('[data-scope="apps"]').getAttribute("aria-pressed"), "true");
  for (const [query,href] of [
    ["Play","https://composer.loftwah.com/play"],
    ["Spin","https://spin.loftwah.com/"],
    ["Top Nine","https://composer.loftwah.com/top-nine"],
    ["Media Studio","https://composer.loftwah.com/media-studio"],
  ]) {
    await search.fill(query);
    const destination = dialog.locator('[data-destination]:visible a[href="'+href+'"]');
    assert.equal(await destination.count(),1,label+" "+query+" destination");
    assert(await destination.isVisible());
  }
  await dialog.locator('[data-scope="all"]').click();
  await search.fill("LDraw");
  const rows = dialog.locator(
    '[data-destination][data-launcher-group="apps"]:not([hidden])',
  );
  assert.equal(
    await rows.count(),
    3,
    label + ": searching LDraw returns the app, samples and guide",
  );
  assert.deepEqual(
    await rows.locator("a").evaluateAll(items => items.map(item=>item.href).sort()),
    ["https://ldraw.loftwah.com/", "https://ldraw.loftwah.com/#examples", "https://ldraw.loftwah.com/guide/"],
  );
  const row = rows.first();
  const link = row.locator("a");
  assert.equal(
    await link.getAttribute("href"),
    "https://ldraw.loftwah.com/",
    label + ": LDraw links to its own application",
  );
  const tile = row.locator("img");
  const tilePath = "/brand/apps/ldraw-mark-03fbc34fa9f7.svg";
  assert.equal(
    await tile.getAttribute("src"),
    new URL(tilePath, page.url()).href,
    label + ": the local tile is used",
  );
  assert.equal(await tile.getAttribute("alt"), "");
  await tile.evaluate((img) => img.decode());
  const decoded = await tile.evaluate((img) => ({
    width: img.naturalWidth,
    height: img.naturalHeight,
  }));
  assert.ok(
    decoded.width > 0 && decoded.height > 0,
    label + ": the tile decodes",
  );
  assert.equal(
    (await dialog.locator('[role="status"]').textContent()).trim(),
    "3 results",
  );
  // Arrow keys select the visible result; ordinary typing returns to search.
  await dialog.locator("[data-close-apps]").focus();
  await page.keyboard.press("ArrowDown");
  assert.equal(
    await row.evaluate((el) => el.dataset.active),
    "true",
    label + ": ArrowDown selects the LDraw row",
  );
  await page.keyboard.press("l");
  assert.equal(
    await search.evaluate((el) => el === document.activeElement),
    true,
    label + ": typing after arrow selection returns to search",
  );
  await search.fill("LDraw");
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
    label + ": the open menu does not overflow horizontally",
  );
  const screenshot = output + "/apps-menu-" + label + ".png";
  await capture(page, { path: screenshot });
  await page.keyboard.press("Escape");
  assert.equal(
    await dialog.evaluate((el) => el.open),
    false,
    label + ": Escape closes a nonempty search",
  );
  return {
    search: "LDraw",
    visible_app_rows: 3,
    status: "3 results",
    href: "https://ldraw.loftwah.com/",
    tile: decoded,
    keyboard: "ArrowDown selects, typing returns to search, Escape closes",
    screenshot: path.basename(screenshot),
  };
}
async function checkReplacementRecovery(browser, base, label, options) {
  const context = await browser.newContext({ ...options, acceptDownloads: true });
  const page = (activePage = await context.newPage());
  const originalName = path.basename(file);
  const replacement = path.resolve("public/examples/garden-form.pdf");
  const nameField = page.locator('[data-field="full_name"]');
  const referenceField = page.locator('[data-field="reference_code"]');
  const mark = page.locator('#additions [data-kind="text"]');
  const undo = page.locator("#undo:visible, #undo-mobile:visible");
  const redo = page.locator("#redo:visible, #redo-mobile:visible");
  const renderReady = () => page.waitForFunction(() => {
    const editorPage = document.getElementById("page");
    return editorPage.dataset.rendered === "0" && !editorPage.inert &&
      !document.getElementById("open").disabled;
  });
  const openReplacement = async () => {
    await page.locator("#open").click();
    const chooser = page.waitForEvent("filechooser");
    await page.locator("#confirm-replace").click();
    await (await chooser).setFiles(replacement);
  };

  // Hold a replacement while the user continues editing the open document.
  await page.goto(base);
  await page.locator("#pdf-file").setInputFiles(file);
  await renderReady();
  await page.evaluate(() => {
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      File.prototype.arrayBuffer = original;
      await new Promise(resolve => { window.resumeRead = resolve; });
      return original.call(this);
    };
  });
  await page.locator("#pdf-file").setInputFiles(replacement);
  await page.waitForFunction(() => !!window.resumeRead);
  await nameField.fill("Late revision");
  await nameField.press("Tab");
  await page.evaluate(() => window.resumeRead());
  await page.waitForFunction(() => document.querySelector("#status").textContent.includes("PDF changed"));
  assert.equal(await nameField.inputValue(), "Late revision");
  assert.equal(await page.locator("#filename").textContent(), originalName);
  await openReplacement();
  await page.waitForFunction(() => document.querySelector("#filename").textContent === "garden-form.pdf");
  receipt.checks["slow_file_retains_edits_" + label] = "pass";

  // Hold a sample beyond the point where the user has edited their own PDF.
  const workshop = "**/examples/moss-workshop-ballot.pdf";
  const sampleUrl = new URL("?sample=workshop", base).href;
  await page.goto(sampleUrl);
  await renderReady();
  assert.equal(await page.locator("#filename").textContent(), "Moss workshop ballot.pdf");
  await page.route(workshop, route => route.fulfill({ status: 503 }));
  await page.goto(sampleUrl);
  await page.locator("#import-help").waitFor();
  await page.locator("#pdf-file").setInputFiles(file);
  await renderReady();
  assert.equal(await page.locator("#filename").textContent(), originalName);
  await page.unroute(workshop);
  // The underlying file can disappear between selection and reading.
  await page.evaluate(() => {
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      File.prototype.arrayBuffer = original;
      return Promise.reject(new DOMException("Unavailable", "NotReadableError"));
    };
  });
  await page.locator("#pdf-file").setInputFiles(replacement);
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("Couldn’t read") &&
    document.querySelector("#pdf-file").files.length === 0);
  assert.equal(await page.locator("#filename").textContent(), originalName);
  await page.locator("#pdf-file").setInputFiles(replacement);
  await page.waitForFunction(() => document.querySelector("#filename").textContent === "garden-form.pdf");

  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(workshop, async route => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  const arriving = page.waitForRequest(workshop);
  await page.goto(sampleUrl, { waitUntil: "domcontentloaded" });
  await arriving;
  try {
    const chooser = page.waitForEvent("filechooser");
    await page.locator("#start-open").click();
    await (await chooser).setFiles(file);
    await renderReady();
    await nameField.fill("Fictional personal copy");
    await nameField.press("Tab");
    const received = page.waitForResponse(workshop);
    release();
    await (await received).finished();
    await page.evaluate(() => new Promise(done =>
      requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await renderReady();
    assert.equal(await page.locator("#filename").textContent(), originalName);
    assert.equal(await nameField.inputValue(), "Fictional personal copy");
    assert(await undo.isEnabled());
    receipt.checks["late_sample_preserves_local_" + label] = "pass";
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }

  await page.goto(base);
  await page.locator("#pdf-file").setInputFiles(file);
  await renderReady();
  await nameField.fill("Fictional retained name");
  const originalReference = await referenceField.inputValue();
  await page.locator('[data-tool="text"]').click();
  await page.locator("#surface").click({ position: { x: 45, y: 73 } });
  await page.locator("#text-content").fill("Fictional retained mark");
  await page.locator("#finish-text").click();
  await page.locator('[data-tool="select"]').click();
  await referenceField.fill("LAB-9999");
  await referenceField.press("Tab");
  await undo.click();
  assert.equal(await referenceField.inputValue(), originalReference);
  assert.equal(await mark.count(), 1);
  assert(await redo.isEnabled());

  const originalCanvas = await page.locator("#canvas").elementHandle();
  const originalGeometry = await page.locator("#page").getAttribute("style");
  await page.evaluate(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...args) {
      if (!this.isConnected && this.width > 200 && args[0] === "2d") {
        HTMLCanvasElement.prototype.getContext = getContext;
        window.paperworkCandidateFailed = true;
        throw new Error("Controlled first-render failure");
      }
      return getContext.apply(this, args);
    };
  });
  await openReplacement();
  await page.waitForFunction(() =>
    window.paperworkCandidateFailed && !document.getElementById("open").disabled,
  );
  assert.equal(await page.locator("#filename").textContent(), originalName);
  assert.equal(await page.locator("#page").getAttribute("style"), originalGeometry);
  assert(await originalCanvas.evaluate((canvas) => canvas === document.getElementById("canvas")));
  await renderReady();
  assert.equal(await page.locator("#document-state").getAttribute("data-state"), "changed");
  assert.equal(await nameField.inputValue(), "Fictional retained name");
  assert.equal(await mark.count(), 1);
  assert.match(await page.locator("#status").textContent(), /first page.*different PDF or a new copy/);
  await capture(page, { path: output + "/replacement-recovery-" + label + ".png" });

  await undo.click();
  assert.equal(await mark.count(), 0);
  await redo.click();
  assert.equal(await mark.count(), 1);
  await redo.click();
  assert.equal(await referenceField.inputValue(), "LAB-9999");
  await nameField.fill("Fictional verified name");
  await page.locator("#page").focus();
  const download = page.waitForEvent("download");
  if (options.hasTouch) await page.locator("#save").tap();
  else await page.locator("#save").click();
  const completedPath = await (await download).path();
  const bytes = readFileSync(completedPath);
  const completed = await PDFDocument.load(bytes);
  assert.equal(completed.getForm().getTextField("full_name").getText(), "Fictional verified name");
  assert.equal(completed.getForm().getTextField("reference_code").getText(), "LAB-9999");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    data: new Uint8Array(bytes),
    standardFontDataUrl: path.resolve("node_modules/pdfjs-dist/standard_fonts") + "/",
  });
  try {
    const independentlyOpened = await task.promise;
    const content = await (await independentlyOpened.getPage(1)).getTextContent();
    assert(content.items.map((item) => item.str).join(" ").includes("Fictional retained mark"));
  } finally {
    await task.destroy();
  }

  await nameField.fill("Fictional confirmation");
  await nameField.press("Tab");
  await openReplacement();
  await page.waitForFunction(() => document.getElementById("filename").textContent === "garden-form.pdf");
  await renderReady();
  assert.equal(await page.locator("#document-state").getAttribute("data-state"), "ready");
  assert.equal(await mark.count(), 0);
  receipt.checks["open_render_failure_preserves_work_" + label] = "pass";
  await context.close();
}

async function checkAll(browser, base, getPhoneBrowser) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
  });
  const page = (activePage = await context.newPage()),
    errors = [],
    requests = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) =>
    requests.push({ url: r.url(), method: r.method(), body: r.postData() }),
  );
  await page.goto(base);
  await page.locator(".sample-preview .sample-press").evaluate((img) => img.decode());
  const publicTitle =
    JSON.parse(readFileSync("public/paperwork.json", "utf8")).title +
    " — Fill, sign and edit PDFs in your browser";
  assert.equal(await page.title(), publicTitle);
  if (existsSync("site.json")) {
    const publicOrigin = JSON.parse(readFileSync("site.json", "utf8")).origin;
    const metadata = await page.evaluate(() => ({
      canonical: document.querySelector('link[rel="canonical"]').href,
      schema: JSON.parse(
        document.querySelector('script[type="application/ld+json"]')
          .textContent,
      ),
      image: document.querySelector('meta[property="og:image"]').content,
    }));
    assert.equal(metadata.canonical, publicOrigin + "/");
    assert.equal(metadata.schema.url, publicOrigin + "/");
    assert.equal(metadata.image, publicOrigin + sharePath);
    receipt.checks.static_and_rendered_search_sharing_metadata = "pass";
  }

  assert.equal(await page.locator("#save").isVisible(), false);
  await capture(page, { path: output + "/welcome-desktop-dark.png" });
  await page.locator("#theme").click();
  await capture(page, { path: output + "/welcome-desktop-light.png" });
  await page.locator("#theme").click();
  await page.locator(".shortcuts-trigger").click();
  assert(
    await page
      .locator("#shortcuts")
      .evaluate((node) => node.matches(":popover-open")),
  );
  await page.keyboard.press("Escape");
  assert.equal(
    await page
      .locator("#shortcuts")
      .evaluate((node) => node.matches(":popover-open")),
    false,
  );
  await page.locator("#pdf-file").setInputFiles(file);
  const ready = async (n) =>
    page.waitForFunction(
      (n) =>
        document.querySelector("#page").dataset.rendered === String(n) &&
        document.querySelector("#page").getAttribute("aria-busy") === "false",
      n,
    );
  await ready(0);
  const desktopSpace = await page
    .locator("#workspace")
    .evaluate((el) => ({ height: el.clientHeight, viewport: innerHeight }));
  assert(
    desktopSpace.height / desktopSpace.viewport >= 0.8,
    "Desktop document should own at least 80% of the viewport",
  );
  assert.equal(await page.locator(".context-bar").isVisible(), true);
  assert.equal(await page.locator("#active-tool").textContent(), "Select");
  assert.equal(await page.locator("footer").isVisible(), false);
  await page.locator('button[data-tool="pen"]').click();
  assert.equal(await page.locator(".context-bar").isVisible(), true);
  assert.equal(await page.locator("#active-tool").textContent(), "Pen");
  await page.locator("#more-actions").click();
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#page").getAttribute("data-tool"), "pen");
  await page.locator('button[data-tool="select"]').click();
  receipt.checks.compact_desktop_document_space = desktopSpace;
  receipt.checks.apps_menu_ldraw_desktop = await checkLdrawAppsMenu(
    page,
    "desktop",
    () => page.locator("[data-open-apps]").click(),
  );

  await page.waitForFunction(
    () => document.querySelector("#document-state").dataset.state === "ready",
  );
  await page.locator('[data-field="full_name"]').fill("Temporary polish check");
  assert.equal(
    await page.locator("#document-state").getAttribute("data-state"),
    "changed",
  );
  assert(await page.locator("#undo").isEnabled());
  await page.locator("#undo").click();
  assert.equal(
    await page.locator("#document-state").getAttribute("data-state"),
    "ready",
  );
  await page.locator("#redo").click();
  assert.equal(
    await page.locator("#document-state").getAttribute("data-state"),
    "changed",
  );
  await page.locator("#undo").click();
  const originalName = await page
    .locator('[data-field="full_name"]')
    .inputValue();
  await page.locator('[data-field="full_name"]').fill("Clear-menu regression");
  await page.locator("#more-actions").click();
  await page.locator("#clear-field").click();
  assert.equal(await page.locator('[data-field="full_name"]').inputValue(), "");
  await page.locator("#undo").click();
  assert.equal(
    await page.locator('[data-field="full_name"]').inputValue(),
    "Clear-menu regression",
  );
  await page.locator("#undo").click();
  assert.equal(
    await page.locator('[data-field="full_name"]').inputValue(),
    originalName,
  );
  // Inline clear is discoverable without opening More, and stays undoable.
  await page.locator('[data-field="contact_email"]').focus();
  assert(await page.locator("#clear-field-inline").isVisible());
  await page.locator("[data-field=contact_email]").fill("Not the final answer");
  await page.locator("#clear-field-inline").click();
  assert.equal(
    await page.locator('[data-field="contact_email"]').inputValue(),
    "",
  );
  await page.locator("#undo").click();
  await capture(page, { path: output + "/desktop-fields.png" });

  // Text stays active across several entries; Done does not switch tools.
  await page.locator('button[data-tool="text"]').click();
  const textPoint = await coords(245, 400);
  await page.mouse.move(textPoint.x, textPoint.y);
  assert((await page.locator("#tool-preview *").count()) > 0);
  await tap(245, 400);
  await page.locator("#text-content").fill("First sticky note");
  await page.locator("#finish-text").click();
  assert.equal(await page.locator("#page").getAttribute("data-tool"), "text");
  assert.equal(await page.locator("#active-tool").textContent(), "Text");
  await tap(245, 430);
  await page.locator("#text-content").fill("Second sticky note");
  await page.locator("#finish-text").click();
  assert.equal(
    await page.locator('#additions [data-kind="text"]').count(),
    2,
  );
  await page.locator("#undo").click();
  await page.locator("#undo").click();
  assert.equal(
    await page.locator('#additions [data-kind="text"]').count(),
    0,
  );
  await page.locator('button[data-tool="select"]').click();

  // Tick preview uses the exact committed geometry.
  await page.locator('button[data-tool="tick"]').click();
  const onField = await coords(140, 185);
  await page.mouse.click(onField.x, onField.y);
  assert.match(await page.locator("#status").innerText(), /form field may cover/);
  await page.keyboard.press("Escape");
  await page.locator("#review").click();
  await page.locator("#review-search").fill("overlaps");
  assert.equal(await page.locator("#review-list button:visible").count(), 1);
  await page.locator("#review-list button").filter({ hasText: "Overlaps" }).click();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.kind), "tick");
  receipt.checks.review_recovers_covered_tick = "pass";
  await page.locator('button[data-tool="tick"]').click();
  await page.locator("#undo").click();
  const tickPoint = await coords(430, 390);
  const ticks = page.locator('#additions [data-kind="tick"]');
  const beforeTickCount = await ticks.count();
  for (const button of ["right", "middle"]) {
    await page.mouse.click(tickPoint.x, tickPoint.y, { button });
    assert.equal(await ticks.count(), beforeTickCount, `${button} click placed a tick`);
  }
  await page.mouse.move(tickPoint.x, tickPoint.y);
  const previewTick = await page
    .locator("#tool-preview polyline")
    .getAttribute("points");
  await page.mouse.down();
  await page.mouse.up();
  const committedTick = await page
    .locator('#additions [data-kind="tick"] polyline')
    .last()
    .getAttribute("points");
  assert.equal(previewTick, committedTick);
  assert.equal(await ticks.count(), beforeTickCount + 1);
  receipt.checks.primary_button_only_places_tick = "pass";
  await page.locator("#undo").click();
  await page.locator('button[data-tool="select"]').click();

  // A drag creates a true circle and leaves Circle active for the next one.
  await page.locator('button[data-tool="circle"]').click();
  const circleStart = await coords(320, 460),
    circleEnd = await coords(420, 545);
  await page.mouse.move(circleStart.x, circleStart.y);
  await page.mouse.down();
  await page.mouse.move(circleEnd.x, circleEnd.y, { steps: 8 });
  await page.mouse.up();
  assert.equal(
    await page.locator('#additions [data-kind="circle"]').count(),
    1,
  );
  assert.equal(
    await page.locator("#page").getAttribute("data-tool"),
    "circle",
  );
  assert.equal(
    await page.locator("#active-tool").textContent(),
    "Circle",
  );
  await page.locator('button[data-tool="select"]').click();
  receipt.checks.sticky_tools_preview_circle_and_clear_field = "pass";
  assert(await page.locator('[data-field="immutable_id"]').isDisabled());
  assert.equal(
    await page
      .locator('[data-field="reference_code"]')
      .getAttribute("maxlength"),
    "12",
  );
  for (const key of [
    "full_name",
    "reference_code",
    "contact_email",
    "comments",
  ]) {
    await page
      .locator(`[data-field="${key}"]`)
      .fill(
        "Temporary fictional answer".slice(
          0,
          key === "reference_code" ? 12 : 100,
        ),
      );
    await page.locator(`[data-field="${key}"]`).fill(expected[key]);
  }
  await page.locator('[data-field="subscribe"]').check();
  await page.locator('[data-field="subscribe"]').uncheck();
  await page.locator('[data-field="subscribe"]').check();
  await page.locator('[data-field="terms_seen"]').uncheck();
  await page.locator('[data-field="terms_seen"]').check();
  await page.locator('[data-field="terms_seen"]').uncheck();
  const byPost = page.getByRole("radio", { name: "contact method, Post", exact: true });
  await byPost.focus();
  await byPost.press("Space");
  assert.equal(await byPost.isChecked(), true);
  const inPerson = page.getByRole("radio", { name: "contact method, In Person", exact: true });
  await byPost.press("ArrowRight");
  assert.equal(await inPerson.isChecked(), true);
  receipt.checks.distinct_native_radio_labels = "pass";
  const delivery = page.locator('[data-field="delivery_window"]');
  await delivery.focus();
  await page.locator("#clear-field-inline").click();
  assert.equal(await delivery.inputValue(), "");
  assert.equal(await delivery.locator("option:checked").textContent(), "Choose…");
  await page.locator("#next-blank").click();
  assert.equal(await delivery.evaluate(el => el === document.activeElement), true);
  await delivery.selectOption("Morning");
  await page.locator('[data-field="delivery_window"]').selectOption("Evening");
  await page.locator('[data-field="document_type"]').selectOption("Amendment");
  await page.locator('[data-field="document_type"]').selectOption("Follow-up");
  const go = async (n) => {
    await page.locator("#page-number").focus();
    await page.locator("#page-number").selectOption({ value: String(n) });
    console.log(
      "Page navigation",
      n,
      await page.locator("#page-number").inputValue(),
    );
    await ready(n);
  };
  await go(1);
  await page.locator("#zoom-in").click();
  await ready(1);
  const manualZoom = await page.locator("#zoom-label").textContent();
  await page.locator('[data-field="case_note"]').focus();
  await page.locator("#clear-field-inline").click();
  await go(0);
  await page.locator("#next-blank").click();
  await ready(1);
  await page.waitForFunction(() => document.activeElement.dataset.field === "case_note");
  assert.equal(await page.locator("#zoom-label").textContent(), manualZoom);
  receipt.checks.find_blank_across_pages_and_clear_dropdown = "pass";
  await go(0);
  await page.locator("#review").click();
  assert.equal(await page.locator("#review-search").inputValue(), "");
  await page.locator("#review-search").fill("no matching field or mark");
  assert.equal(await page.locator("#review-list :visible").count(), 0);
  assert.match(await page.locator("#review-count").innerText(), /No matches/);
  await page.locator("#review-search").fill("page 2 native");
  await page.locator("#review-search").press("Enter");
  assert.equal(await page.locator("#review-list button:visible").first().evaluate(el => el === document.activeElement), true);
  await page.locator("#review-search").fill(" PAGE 2 ");
  assert.ok((await page.locator("#review-list button:visible").allInnerTexts()).every(text => text.includes("Page 2")));
  await page.locator("#review-list button").filter({ hasText: /Native field on same page as drawings/i }).first().click();
  await ready(1);
  await page.waitForFunction(() => document.activeElement.dataset.field === "case_note");
  assert.equal(await page.locator("#zoom-label").textContent(), manualZoom);
  receipt.checks.review_jumps_across_pages = "pass";
  await go(2);
  assert.equal(
    await page.locator("#zoom-label").textContent(),
    manualZoom,
    "Manual zoom should survive a page change",
  );
  await page.locator("#fit").click();
  await ready(2);
  await go(1);
  receipt.checks.zoom_persists_between_pages = "pass";
  await page.locator('[data-field="case_note"]').fill("Before the pen");
  async function coords(x, y) {
    await page.locator("#workspace").evaluate((el, y) => {
      el.scrollTop = Math.max(
        0,
        (y * parseFloat(document.querySelector("#page").style.width)) / 595 -
          220,
      );
    }, y);
    const box = await page.locator("#page").boundingBox();
    const scale =
      box.width /
      (await page.locator("#additions").getAttribute("viewBox")).split(" ")[2];
    return { x: box.x + x * scale, y: box.y + y * scale };
  }
  async function tap(x, y) {
    const p = await coords(x, y);
    await page.mouse.click(p.x, p.y);
  }
  // Expected centres are measured in the original fixture, in displayed page
  // points. A mark in the same broad region can still miss a printed box.
  async function checkMark(selector, x, y) {
    const bounds = await page.locator("#additions " + selector).evaluate((mark) => {
      const box = mark.getBBox();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    });
    assert(
      Math.hypot(bounds.x - x, bounds.y - y) < 2,
      `${selector} missed the printed target at ${x}, ${y}: ${JSON.stringify(bounds)}`,
    );
  }
  async function stroke(points, tool = "pen") {
    await page.locator(`button[data-tool="${tool}"]`).click();
    await coords(points[0][0], points[0][1]);
    const box = await page.locator("#page").boundingBox(),
      v = (await page.locator("#additions").getAttribute("viewBox")).split(" "),
      s = box.width / Number(v[2]);
    await page.mouse.move(box.x + points[0][0] * s, box.y + points[0][1] * s);
    await page.mouse.down();
    const active = page.locator('#additions [data-kind="ink"]').last();
    let first;
    for (const [x, y] of points.slice(1)) {
      await page.mouse.move(box.x + x * s, box.y + y * s, { steps: 8 });
      if (tool !== "pen" && tool !== "highlight") continue;
      first ??= await active.elementHandle();
      assert(await first.evaluate((node) => node.isConnected));
    }
    if (!first) return page.mouse.up();
    const draft = await active.locator("polyline").evaluateAll((lines) =>
      lines.map((line) => line.getAttribute("points")),
    );
    assert.equal(draft.length, 2);
    assert.equal(draft[0], draft[1]);
    await page.mouse.up();
    assert.equal(await active.locator("polyline").first().getAttribute("points"), draft[0]);
  }
  async function text(x, y, value) {
    await page.locator('button[data-tool="text"]').click();
    await tap(x, y);
    await page.locator("#text-content").fill(value);
    await page.locator("#finish-text").click();
  }
  await page.locator('button[data-tool="pen"]').click();
  await page.locator("#size").selectOption("1.5");
  const finePenStart = await coords(60, 500);
  await page.mouse.move(finePenStart.x, finePenStart.y);
  const previewDiameter =
    2 * Number(await page.locator("#tool-preview circle").getAttribute("r"));
  await stroke([
    [60, 500],
    [110, 486],
    [155, 500],
    [210, 483],
  ]);
  const finePenStroke = page
    .locator('#additions [data-kind="ink"] polyline')
    .first();
  assert.equal(
    Number(await finePenStroke.getAttribute("stroke-width")),
    previewDiameter,
  );
  assert.equal(previewDiameter, 1.5);
  receipt.checks.fine_pen_preview_matches_stroke = "pass";
  await page.locator("#size").selectOption("2.5");
  await stroke([
    [60, 530],
    [100, 520],
    [150, 530],
  ]);
  assert.equal(await page.locator("#additions [data-object]").count(), 2);
  await page.locator('button[data-tool="eraser"]').click();
  await tap(100, 520);
  assert.equal(await page.locator("#additions [data-object]").count(), 1);
  await page.locator("#undo").click();
  assert.equal(await page.locator("#additions [data-object]").count(), 2);
  await page.locator("#redo").click();
  assert.equal(await page.locator("#additions [data-object]").count(), 1);
  await stroke(
    [
      [330, 518],
      [400, 518],
      [520, 518],
    ],
    "highlight",
  );
  await text(60, 380, "Fictional note, corrected.");
  await page.locator('button[data-tool="tick"]').click();
  await tap(347.5, 395.4);
  await checkMark('[data-kind="tick"] polyline', 347.5, 395.4);
  await page.locator('button[data-tool="select"]').click();
  await page.locator('#additions [data-kind="text"]').last().click();
  const textSelection = JSON.parse(
    await page
      .locator("#additions .selection-outline")
      .getAttribute("data-page-space"),
  );
  assert(
    textSelection.w < 188,
    "Text selection should hug the rendered words, not the 190pt layout box",
  );
  await page.locator('#additions [data-kind="tick"]').click();
  const tickSelection = JSON.parse(
    await page
      .locator("#additions .selection-outline")
      .getAttribute("data-page-space"),
  );
  assert(
    tickSelection.w < 40,
    "Tick selection should hug the painted mark",
  );
  receipt.checks.tight_selection_bounds = "pass";
  const layoutNow = () =>
    page.evaluate(() => {
      const box = (selector) => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return {
          x: +rect.x.toFixed(1),
          y: +rect.y.toFixed(1),
          w: +rect.width.toFixed(1),
          h: +rect.height.toFixed(1),
        };
      };
      return {
        toolbar: box(".toolbar"),
        page: box("#page"),
        pageBar: box(".page-bar"),
        scrollTop: document.querySelector("#workspace").scrollTop,
      };
    });
  const assertStationary = async (before, label) => {
    const after = await layoutNow();
    assert.deepEqual(after, before, `${label} must not move the workspace`);
  };
  const addSignatureFile = async (file) => {
    const chooser = page.waitForEvent("filechooser");
    await page.locator("#add-signature").click();
    await (await chooser).setFiles(file);
  };
  // Dispatch fictional files inside this page. Never touch the system clipboard.
  const paste = (selector, kind) =>
    page.evaluate(({ selector, kind, bytes }) => {
      const transfer = new DataTransfer();
      const add = () => transfer.items.add(
        new File([new Uint8Array(kind === "invalid" ? [1, 2] : bytes)], "demo.png", { type: "image/png" }),
      );
      if (kind === "text") transfer.setData("text/plain", "Fictional");
      else add();
      if (kind === "multiple") add();
      const event = new ClipboardEvent("paste", {
        bubbles: true, cancelable: true, clipboardData: transfer,
      });
      const target = document.querySelector(selector);
      target.dispatchEvent(event);
      if (kind === "cancel") document.querySelector("#signature-tray").hidePopover();
      return event.defaultPrevented;
    }, { selector, kind, bytes: [...readFileSync(fixture + "/demo-signature-transparent.png")] });
  assert.equal(await paste("#add-signature","image"),false);
  const signatureLayout = await layoutNow();
  await page.locator("#signature").click();
  assert.equal(
    await page.locator("#signature-tray").evaluate((node) => node.matches(":popover-open")),
    true,
    "Signature opens a floating picker",
  );
  await capture(page, { path: output + "/signature-picker-empty.png" });
  await page.locator("#reuse-signature").check();
  await assertStationary(signatureLayout, "Opening the signature picker");
  assert.equal(await paste("#add-signature", "text"), false);
  assert.equal(await paste("#page", "image"), false);
  assert.equal(await paste("#add-signature", "multiple"), true);
  assert.match(await page.innerText("#signature-error"), /one PNG/);
  assert.equal(await paste("#add-signature", "invalid"), true);
  await page.waitForSelector('#signature-error:text("Choose a PNG")');
  assert.equal(await page.locator("#signature-list li").count(), 0);
  assert.equal(await paste("#add-signature", "cancel"), true);
  await page.locator("#signature").click();
  await page.waitForFunction(() => document.activeElement?.id === "add-signature");
  assert.equal(await page.locator("#signature-list li").count(), 0);
  assert.equal(await paste("#add-signature", "image"), true);
  receipt.checks.picker_scoped_png_paste = "pass";
  await page.waitForFunction(
    () => document.querySelector("#page").dataset.tool === "image",
  );
  assert.equal(await page.locator("#signature-list li").count(), 1);
  assert.equal(
    await page.locator("#signature-tray").evaluate((node) => node.matches(":popover-open")),
    false,
    "Importing a signature closes the picker",
  );
  await assertStationary(signatureLayout, "Importing a signature");
  await tap(150, 640);
  // Adjust the new compact signature into the fixture's designated ROI.
  const signatureGrip = page.locator("#additions .handle");
  await signatureGrip.scrollIntoViewIfNeeded();
  const firstGrip = await signatureGrip.boundingBox();
  const gripX = firstGrip.x + firstGrip.width / 2,
    gripY = firstGrip.y + firstGrip.height / 2;
  await page.mouse.move(gripX, gripY);
  await page.mouse.down();
  await page.mouse.move(gripX + 45, gripY + 15, { steps: 6 });
  await page.mouse.up();
  const secondSignatureLayout = await layoutNow();
  await page.locator("#signature").click();
  assert.equal(
    await page.locator("#signature-preview-image").evaluate((img) => img.naturalWidth > 20),
    true,
    "The picker shows a real preview of the selected signature",
  );
  await capture(page, { path: output + "/signature-picker-preview.png" });
  await addSignatureFile("public/examples/fictional-signature.png");
  await page.waitForFunction(
    () => document.querySelectorAll("#signature-list li").length === 2,
  );
  assert.equal(await page.locator("#signature-list li").count(), 2);
  await assertStationary(secondSignatureLayout, "Adding a second signature");
  await page.locator("#signature").click();
  await page.locator(".stamp-option").first().click();
  assert.equal(
    await page.locator("#signature-tray").evaluate((node) => node.matches(":popover-open")),
    false,
    "Choosing a signature closes the picker while keeping the stamp active",
  );
  assert.equal(await page.locator("#page").getAttribute("data-tool"), "image");
  await assertStationary(secondSignatureLayout, "Choosing a signature");
  await tap(420, 650);
  await page.locator("#signature").click();
  await page.locator(".stamp-remove").first().click();
  assert.equal(await page.locator("#signature-list li").count(), 1);
  assert.equal(
    await page.locator('#additions [data-kind="image"]').count(),
    2,
    "Removing a picker stamp must not remove placed copies",
  );
  receipt.checks.multi_signature_picker_and_remove = "pass";
  await page.keyboard.press("Escape");
  assert.equal(
    await page.locator("#signature-tray").evaluate((node) => node.matches(":popover-open")),
    false,
    "Escape closes the signature picker",
  );
  await page.locator('button[data-tool="select"]').click();
  let signature = page
    .locator("#additions [data-object]")
    .filter({ has: page.locator("image") })
    .first();
  await signature.scrollIntoViewIfNeeded();
  let box = await signature.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    box.x + box.width / 2 + 55,
    box.y + box.height / 2 - 15,
    { steps: 10 },
  );
  await page.mouse.up();
  let handle = page.locator("#additions .handle");
  await handle.scrollIntoViewIfNeeded();
  box = await handle.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    box.x + box.width / 2 + 65,
    box.y + box.height / 2 + 20,
    { steps: 10 },
  );
  await page.mouse.up();
  const imageSelection = JSON.parse(
    await page
      .locator("#additions .selection-outline")
      .getAttribute("data-page-space"),
  );
  assert(
    Math.abs(imageSelection.w / imageSelection.h - 3.3693) < 0.03,
    "Signature selection and resizing should follow the visible alpha bounds",
  );
  receipt.checks.signature_alpha_bounds_and_proportional_resize = "pass";
  await page.locator('[data-field="case_note"]').fill(expected.case_note);
  await page.locator('[data-field="case_note"]').press("Tab");
  await capture(page, { path: output + "/desktop-mixed.png" });
  const mixedObjects = await page.locator("#additions [data-object]").count();
  assert.equal(mixedObjects, 6);
  await go(2);
  // Authored page-space target centres transformed to its displayed 90-degree coordinates.
  for (const [x, y] of [
    [337, 143],
    [337, 428],
    [337, 695],
  ]) {
    await stroke([
      [x - 14, y - 14],
      [x + 14, y + 14],
    ]);
    await stroke([
      [x + 14, y - 14],
      [x - 14, y + 14],
    ]);
    await text(x - 50, y + 25, "Rotation target");
  }
  await page.locator("#zoom-in").click();
  await ready(2);
  await page.locator("#zoom-out").click();
  await ready(2);
  await capture(page, { path: output + "/desktop-rotated.png" });
  await go(3);
  await text(85, 164, "Alex Example");
  await page.locator('button[data-tool="tick"]').click();
  await tap(222, 341);
  await checkMark('[data-kind="tick"] polyline', 222, 341);
  await stroke(
    [
      [280, 288],
      [304, 312],
    ],
    "circle",
  );
  await checkMark('[data-kind="circle"] circle', 292, 300);
  await stroke([
    [56, 421],
    [65, 428],
    [78, 412],
  ]);
  receipt.checks.printed_boxes_and_scan_choice_c = "pass";
  // The chosen stamp stays active after one copy; Select had resized the
  // previous copy, so reopen the picker and choose a stamp for this page.
  await page.locator("#signature").click();
  await page.locator(".stamp-option").first().click();
  await tap(175, 560);
  await capture(page, { path: output + "/desktop-scan.png" });
  await go(0);
  assert.equal(
    await page.locator('[data-field="full_name"]').inputValue(),
    expected.full_name,
  );
  assert.equal(
    await page
      .locator('[data-field="contact_method"][value="InPerson"]')
      .isChecked(),
    true,
  );
  await go(1);
  assert.equal(
    await page.locator('[data-field="case_note"]').inputValue(),
    expected.case_note,
  );
  assert.equal(
    await page.locator("#additions [data-object]").count(),
    mixedObjects,
  );
  await page.locator("#more-actions").click();
  const originalPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download original PDF" }).click();
  const original = await originalPromise;
  assert.equal(original.suggestedFilename(), path.basename(file));
  assert.deepEqual(readFileSync(await original.path()), readFileSync(file));
  assert.equal(
    await page.locator("#document-state").getAttribute("data-state"),
    "changed",
  );
  assert.equal(
    await page.locator('[data-field="case_note"]').inputValue(),
    expected.case_note,
  );
  receipt.checks.original_pdf_preserves_source_and_unsaved_edits = "pass";
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#save").click();
  const download = await downloadPromise;
  const completed = output + "/paperwork-lab-interactive-mixed-completed.pdf";
  await download.saveAs(completed);
  const completedBytes = readFileSync(completed);
  await page.locator("#more-actions").click();
  const openCompleted = page.getByRole("link", { name: "Open completed PDF" });
  const openBytes = await openCompleted.evaluate(async (link) =>
    Array.from(new Uint8Array(await (await fetch(link.href)).arrayBuffer())),
  );
  assert.deepEqual(Buffer.from(openBytes), completedBytes);
  await page.keyboard.press("Escape");
  receipt.checks.open_completed_matches_download = "pass";
  const savedForm = (await PDFDocument.load(completedBytes)).getForm();
  assert.match(
    savedForm.getTextField("comments").acroField.getDefaultAppearance(),
    /\s11 Tf/,
  );
  assert.match(
    savedForm.getDropdown("document_type").acroField.getDefaultAppearance(),
    /\s10 Tf/,
  );
  receipt.checks.native_appearance_size_preserved = "pass";
  receipt.downloaded_pdf_sha256 = createHash("sha256")
    .update(completedBytes)
    .digest("hex");
  receipt.checks.field_and_mixed_browser_journey = "pass";
  assert.equal(
    await page.locator("#document-state").getAttribute("data-state"),
    "download-started",
  );
  receipt.checks.document_edit_export_state_and_pending_field_undo = "pass";
  await page.setViewportSize({ width: 1440, height: 1100 });
  for (let i = 0; i < 3; i++) {
    await page.locator("#zoom-out").click();
    await ready(1);
  }
  await capture(page, { path: output + "/editor-overview.png" });
  await page.setViewportSize({ width: 1440, height: 1000 });
  // Print must receive an independently generated *completed* PDF with identical document bytes.
  await page.locator("#print").click();
  await page.locator("#print-frame").waitFor({ state: "attached" });
  const printBytes = await page.evaluate(async () =>
    Array.from(
      new Uint8Array(
        await (
          await fetch(document.querySelector("#print-frame").src)
        ).arrayBuffer(),
      ),
    ),
  );
  assert.equal(
    createHash("sha256").update(Buffer.from(printBytes)).digest("hex"),
    receipt.downloaded_pdf_sha256,
  );
  receipt.checks.print_uses_completed_pdf = "pass";
  assert.equal(
    await page.locator("#document-state").getAttribute("data-state"),
    "print",
  );
  assert.equal(await page.locator("#print-fallback").isVisible(), true);
  await page.locator('[data-field="case_note"]').fill("A later correction");
  assert.equal(await page.locator("#print-fallback").count(), 0);
  assert.equal(await page.locator("#open-completed").getAttribute("href"), null);
  assert.equal(
    await page.locator("#document-state").getAttribute("data-state"),
    "changed",
  );
  await page.locator('[data-field="case_note"]').fill(expected.case_note);
  receipt.checks.stale_print_copy_removed_after_edit = "pass";
  // Mutate a real field during the asynchronous export, before it can publish a blob.
  await page.evaluate(() => {
    document.querySelector("#print").click();
    const field = document.querySelector('[data-field="case_note"]');
    field.value = "An edit made while preparing the PDF";
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("edits changed"),
  );
  assert.equal(await page.locator("#print-fallback").count(), 0);
  assert.equal(await page.locator("#print-frame").count(), 0);
  assert.equal(
    await page.locator('[data-field="case_note"]').inputValue(),
    "An edit made while preparing the PDF",
  );
  await page.locator('[data-field="case_note"]').fill(expected.case_note);
  receipt.checks.edits_during_export_cannot_publish_stale_pdf = "pass";
  // Reopen the downloaded file through the same public UI and verify actual native values.
  await page.locator("#pdf-file").setInputFiles(completed);
  await ready(0);
  assert.equal(
    await page.locator('[data-field="full_name"]').inputValue(),
    expected.full_name,
  );
  assert.equal(await page.locator('[data-field="subscribe"]').isChecked(), true);
  assert.equal(await page.locator('[data-field="terms_seen"]').isChecked(), false);
  assert.equal(await inPerson.isChecked(), true);
  assert.equal(await delivery.inputValue(), expected.delivery_window);
  assert.equal(
    await page.locator('[data-field="document_type"]').inputValue(),
    expected.document_type,
  );
  await go(1);
  assert.equal(
    await page.locator('[data-field="case_note"]').inputValue(),
    expected.case_note,
  );
  await capture(page, { path: output + "/reopened-mixed.png" });
  // Failure recovery with unrelated unsaved work.
  await page.locator('[data-field="case_note"]').fill("Unsaved work retained");
  await page
    .locator("#pdf-file")
    .setInputFiles(fixture + "/negative-password-protected.pdf");
  await page.waitForSelector("#pdf-password");
  await page.click("#prepare-cancel");
  await page.waitForSelector("#prepare-reader", { state: "hidden" });
  assert.equal(
    await page.locator('[data-field="case_note"]').inputValue(),
    "Unsaved work retained",
  );
  await page
    .locator("#pdf-file")
    .setInputFiles(fixture + "/negative-truncated.pdf");
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("damaged"),
  );
  assert.equal(
    await page.locator('[data-field="case_note"]').inputValue(),
    "Unsaved work retained",
  );
  receipt.checks.negative_cases_preserve_work = "pass";
  const storage = await page.evaluate(async () => ({
    local: localStorage.length,
    session: sessionStorage.length,
    databases: (await indexedDB.databases()).length,
  }));
  assert.deepEqual(storage, { local: 0, session: 0, databases: 0 });
  assert.deepEqual(errors, []);
  writeFileSync(output + "/network.json", JSON.stringify(requests, null, 2));
  console.log(
    "Non-app requests",
    requests
      .filter(
        (r) =>
          r.method !== "GET" ||
          (!r.url.startsWith(base) && !r.url.startsWith("blob:")),
      )
      .map((r) => ({ url: r.url.slice(0, 180), method: r.method })),
  );
  assert.equal(
    requests.filter(
      (r) =>
        /^https?:/.test(r.url) &&
        (r.method !== "GET" || !r.url.startsWith(base)),
    ).length,
    0,
  );
  receipt.checks.no_document_egress_or_persistence = "pass";
  writeFileSync(output + "/network.json", JSON.stringify(requests, null, 2));
  // Properties use the same history/export model. Derive the regression in
  // memory from the actual completed corpus; never change the owner fixture.
  const metadataSource = await PDFDocument.load(completedBytes, {
    updateMetadata: false,
  });
  metadataSource.setTitle("Fictional source title");
  metadataSource.setAuthor("Original fictional author");
  metadataSource.setCreator("Fictional Fixture Maker");
  metadataSource.context
    .lookup(metadataSource.context.trailerInfo.Info)
    .set(
      PDFName.of("FictionalCustom"),
      PDFString.of("Fictional private property"),
    );
  const xml =
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator><rdf:Seq><rdf:li>FICTIONAL_XMP_AUTHOR_489</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>';
  metadataSource.catalog.set(
    PDFName.of("Metadata"),
    metadataSource.context.register(
      metadataSource.context.stream(xml, { Type: "Metadata", Subtype: "XML" }),
    ),
  );
  await page.locator("#pdf-file").setInputFiles({
    name: "Fictional metadata.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await metadataSource.save()),
  });
  await page.waitForFunction(
    () =>
      document.querySelector("#page").dataset.rendered === "0" &&
      document.querySelector("#page").getAttribute("aria-busy") === "false",
  );
  // The phone context is touch-only; mouse clicks in WebKit mobile emulation
  // can be mis-hit-tested as the root element. Keep each target's input mode.
  const openProperties = async (target, input = "click") => {
    await target.locator("#more-actions")[input]();
    await target.locator("#properties")[input]();
    await target.locator("#properties-dialog").waitFor({ state: "visible" });
  };
  await openProperties(page);
  assert.equal(
    await page.locator("#property-author").inputValue(),
    "Original fictional author",
  );
  assert(
    (await page.locator("#property-details").textContent()).includes(
      "FICTIONAL_XMP_AUTHOR_489",
    ),
  );
  await page.evaluate(
    (bytes) => {
      const transfer = new DataTransfer();
      transfer.items.add(
        new File([new Uint8Array(bytes)], "Another fictional PDF.pdf", {
          type: "application/pdf",
        }),
      );
      window.dispatchEvent(
        new DragEvent("drop", { bubbles: true, dataTransfer: transfer }),
      );
    },
    Array.from(readFileSync(file)),
  );
  assert(
    (await page.locator("#properties-feedback").textContent()).includes(
      "Apply or cancel",
    ),
  );
  assert.equal(
    await page.locator("#filename").textContent(),
    "Fictional metadata.pdf",
  );
  await page.locator("#clear-properties").click();
  await page.locator("#cancel-properties").click();
  assert.equal(
    (await page.locator("#document-state span").textContent()).trim(),
    "Ready",
  );
  await openProperties(page);
  assert.equal(
    await page.locator("#property-author").inputValue(),
    "Original fictional author",
  );
  const properties = {
    title: "Résumé 日本語 ✨",
    author: "Alex Example",
    subject: "Fictional note\nSecond line",
    keywords: "synthetic, demo; café",
  };
  for (const [key, value] of Object.entries(properties))
    await page.locator("#property-" + key).fill(value);
  await capture(page, { path: output + "/properties-desktop-dark.png" });
  await page.locator('#properties-dialog button[type="submit"]').click();
  assert(
    (await page.locator("#document-state").textContent()).includes(
      "Changes not downloaded",
    ),
  );
  assert.equal(await page.title(), publicTitle);
  const metadataDownload = page.waitForEvent("download");
  await page.locator("#save").click();
  const metadataPath = await (await metadataDownload).path();
  const metadataBytes = readFileSync(metadataPath);
  const metadataPdf = await PDFDocument.load(metadataBytes, {
    updateMetadata: false,
  });
  for (const [key, value] of Object.entries(properties))
    assert.equal(
      metadataPdf["get" + key[0].toUpperCase() + key.slice(1)](),
      value,
    );
  assert.equal(metadataPdf.getCreator(), "Fictional Fixture Maker");
  assert(!metadataPdf.catalog.has(PDFName.of("Metadata")));
  assert(!metadataBytes.includes(Buffer.from("FICTIONAL_XMP_AUTHOR_489")));
  for (const key of Object.keys(expected)) {
    assert.equal(
      metadataPdf
        .getForm()
        .getField(key)
        .acroField.dict.get(PDFName.of("V"))
        ?.toString(),
      savedForm.getField(key).acroField.dict.get(PDFName.of("V"))?.toString(),
      key + " native value survives metadata editing",
    );
  }
  await page.locator("#print").click();
  await page.locator("#print-frame").waitFor({ state: "attached" });
  const metadataPrint = await page.evaluate(async () =>
    Array.from(
      new Uint8Array(
        await (
          await fetch(document.querySelector("#print-frame").src)
        ).arrayBuffer(),
      ),
    ),
  );
  assert.equal(
    createHash("sha256").update(Buffer.from(metadataPrint)).digest("hex"),
    createHash("sha256").update(metadataBytes).digest("hex"),
  );
  await page.locator("#pdf-file").setInputFiles({
    name: "properties-completed.pdf", mimeType: "application/pdf", buffer: metadataBytes,
  });
  await page.waitForFunction(
    () =>
      document.querySelector("#filename").textContent === "properties-completed.pdf" &&
      document.querySelector("#page").dataset.rendered === "0" &&
      document.querySelector("#page").getAttribute("aria-busy") === "false",
  );
  await openProperties(page);
  for (const [key, value] of Object.entries(properties))
    assert.equal(await page.locator("#property-" + key).inputValue(), value);
  await page.keyboard.press("Escape");
  assert.equal(
    await page
      .locator("#more-actions")
      .evaluate((el) => el === document.activeElement),
    true,
  );
  await openProperties(page);
  await page.locator("#clear-properties").click();
  await page.locator('#properties-dialog button[type="submit"]').click();
  await page.locator("#undo").click();
  await openProperties(page);
  assert.equal(
    await page.locator("#property-title").inputValue(),
    properties.title,
  );
  await page.locator("#cancel-properties").click();
  await page.locator("#redo").click();
  const clearDownload = page.waitForEvent("download");
  await page.locator("#save").click();
  const clearPath = await (await clearDownload).path();
  const clearPdf = await PDFDocument.load(readFileSync(clearPath), {
    updateMetadata: false,
  });
  assert.equal(
    clearPdf.context.lookup(clearPdf.context.trailerInfo.Info).keys().length,
    0,
  );
  assert(!clearPdf.catalog.has(PDFName.of("Metadata")));
  assert.equal(
    clearPdf.getForm().getTextField("full_name").getText(),
    expected.full_name,
  );
  assert.equal(clearPdf.getPageCount(), 4);
  assert.equal(
    requests.filter(
      (r) =>
        /^https?:/.test(r.url) &&
        (r.method !== "GET" || !r.url.startsWith(base)),
    ).length,
    0,
  );
  receipt.checks.document_properties_edit_clear_cancel_history_reopen_print =
    "pass";
  assert.deepEqual(errors, []);
  writeFileSync(output + "/network.json", JSON.stringify(requests, null, 2));
  // One phone-sized WebKit journey, using real touch events for pen and browser controls.
  const mobile = await getPhoneBrowser();
  const mobileContext = await mobile.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    acceptDownloads: true,
  });
  const phone = await mobileContext.newPage();
  activePage = phone;
  await phone.goto(base);
  await phone
    .locator(".sample-preview .sample-press")
    .evaluate((img) => img.decode());
  await capture(phone, {
    path: output + "/welcome-phone-dark.png",
    fullPage: true,
  });
  await phone.locator("#theme").tap();
  await capture(phone, {
    path: output + "/welcome-phone-light.png",
    fullPage: true,
  });
  await phone.locator("#theme").tap();
  await phone.locator("#pdf-file").setInputFiles(file);
  await phone.waitForFunction(
    () => document.querySelector("#page").getAttribute("aria-busy") === "false",
  );
  assert.equal(
    await phone.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );

  const phoneSpace = await phone
    .locator("#workspace")
    .evaluate((el) => ({ height: el.clientHeight, viewport: innerHeight }));
  assert(
    phoneSpace.height / phoneSpace.viewport >= 0.7,
    "Phone document should own at least 70% of the viewport",
  );
  await phone.setViewportSize({ width: 390, height: 600 });
  const shortSpace = await phone
    .locator("#workspace")
    .evaluate((el) => ({ height: el.clientHeight, viewport: innerHeight }));
  assert(
    shortSpace.height / shortSpace.viewport >= 0.6,
    "Short phone must retain document space",
  );
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.locator("#more-actions").tap();
  await phone.locator("[data-open-apps]").tap();
  await phone.locator("#app-navigation [data-close-apps]").tap();
  assert(
    await phone
      .locator("#more-actions")
      .evaluate((el) => el === document.activeElement),
  );
  receipt.checks.apps_menu_ldraw_phone = await checkLdrawAppsMenu(
    phone,
    "phone",
    async () => {
      await phone.locator("#more-actions").tap();
      await phone.locator("[data-open-apps]").tap();
    },
  );
  assert(
    await phone
      .locator("#more-actions")
      .evaluate((el) => el === document.activeElement),
    "Escape returns compact focus to the menu trigger",
  );
  receipt.checks.compact_phone_document_space = { phoneSpace, shortSpace };
  assert(await phone.locator("#filename").isVisible());
  assert.equal(
    await phone.locator("#filename").getAttribute("title"),
    "paperwork-lab-interactive-mixed.pdf",
  );
  await phone.locator('[data-field="full_name"]').fill("Phone Example");
  // The save tap must also commit the focused field. A separate blur masks
  // a WebKit regression where the first tap never dispatches a click.
  const [directDownload] = await Promise.all([
    phone.waitForEvent("download"),
    phone.locator("#save").tap(),
  ]);
  const directPdf = await PDFDocument.load(readFileSync(await directDownload.path()));
  assert.equal(directPdf.getForm().getTextField("full_name").getText(), "Phone Example");
  receipt.checks.webkit_focused_field_export = "pass";
  await phone.locator("#page-number").selectOption({ value: "1" });
  await phone.waitForFunction(
    () => document.querySelector("#page").dataset.rendered === "1",
  );
  await phone.locator('button[data-tool="pen"]').tap();
  const phoneBox = await phone.locator("#page").boundingBox();
  const px = phoneBox.x + (70 * phoneBox.width) / 595,
    py = phoneBox.y + (100 * phoneBox.width) / 595;
  await phone.touchscreen.tap(px, py);
  assert.equal(await phone.locator("#additions [data-object]").count(), 1);
  await phone.locator("#undo-mobile").tap();
  assert.equal(await phone.locator("#additions [data-object]").count(), 0);
  await phone.locator("#redo-mobile").tap();
  await phone
    .locator("#signature-file")
    .setInputFiles(fixture + "/demo-signature-transparent.png");
  await phone.waitForFunction(
    () => document.querySelector("#page").dataset.tool === "image",
  );
  await phone.tap("#surface", { position: { x: 90, y: 230 } });
  await phone.locator("#more-actions").tap();
  await phone.locator("#theme").tap();
  await capture(phone, { path: output + "/phone-light.png" });
  await phone.locator("#more-actions").tap();
  await phone.locator("#theme").tap();
  await capture(phone, { path: output + "/phone-dark.png" });
  assert.equal(
    await phone.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  const mobileDownloadPromise = phone.waitForEvent("download");
  await phone.locator("#save").tap();
  const mobileDownload = await mobileDownloadPromise;
  const mobilePdf = await PDFDocument.load(
    readFileSync(await mobileDownload.path()),
  );
  assert.equal(
    mobilePdf.getForm().getTextField("full_name").getText(),
    "Phone Example",
  );
  receipt.checks.webkit_phone_touch_export = "pass";
  await phone.locator("#more-actions").tap();
  if ((await phone.locator("#theme").getAttribute("aria-pressed")) === "true")
    await phone.locator("#theme").tap();
  else await phone.keyboard.press("Escape");
  await openProperties(phone, "tap");
  const propertiesBox = await phone.locator("#properties-dialog").boundingBox();
  assert(propertiesBox.width <= 390 && propertiesBox.height <= 844);
  assert(
    await phone
      .locator("#property-title")
      .evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
  );
  await phone.locator("#property-author").fill("Fictional Phone Editor");
  await capture(phone, { path: output + "/properties-phone-light.png" });
  await phone.locator('#properties-dialog button[type="submit"]').tap();
  const phonePropertiesDownload = phone.waitForEvent("download");
  await phone.locator("#save").tap();
  const phonePropertiesPath = await (await phonePropertiesDownload).path();
  assert.equal(
    (
      await PDFDocument.load(readFileSync(phonePropertiesPath), {
        updateMetadata: false,
      })
    ).getAuthor(),
    "Fictional Phone Editor",
  );
  receipt.checks.phone_properties_export = "pass";
  await mobileContext.close();

  // A prefix match would put page 10 in the results for page 1.
  const numbered = await PDFDocument.create();
  for (let i = 1; i <= 100; i++) {
    const sheet = numbered.addPage();
    const field = numbered.getForm().createTextField("Field " + i);
    field.addToPage(sheet);
    if (i === 1) field.addToPage(sheet, { x: 100, y: 500 });
  }
  const review = await browser.newPage();
  try {
    await review.goto(base);
    await review.locator("#pdf-file").setInputFiles({
      name: "synthetic-pages.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(await numbered.save()),
    });
    const peers = review.locator('#fields [data-field="Field 1"]');
    const next = review.locator("#next-blank");
    await next.waitFor();
    assert.equal(await peers.count(), 2);
    for (const [text, count] of [["A", 99], ["Ada", 99], ["   ", 100], ["", 100]]) {
      await peers.first().fill(text);
      assert.equal(await peers.last().inputValue(), text);
      assert.equal(await next.innerText(), "Next blank (" + count + ")");
    }
    receipt.checks.shared_field_edits = "pass";
    await review.locator("#review").click();
    await review.locator("#review-search").fill("page 1");
    const matches = review.locator("#review-list button:visible");
    assert.equal(await matches.count(), 1);
    assert.match(await matches.innerText(), /Page 1 · Blank/);
    receipt.checks.review_exact_page = "pass";
    await review.locator("#review-pages").click();
    const pages = review.locator("#pages-list button");
    assert.equal(await pages.count(), 100);
    await pages.first().locator("canvas").waitFor();
    assert.equal(await pages.last().locator("canvas").count(),0);
    await pages.last().focus();
    await pages.last().locator("canvas").waitFor();
    assert(await pages.locator("canvas").count()<40);
    await review.keyboard.press("Enter");
    await review.locator('#page[data-rendered="99"]').waitFor();
    assert.equal(await pages.count(),0);
    receipt.checks.lazy_page_previews = "pass";
  } finally {
    await review.close();
  }
}
async function checkRequiredBox(browser, base, width) {
  const pdf = await PDFDocument.create();
  const form = pdf.getForm();
  for (const name of ["Optional", "Consent", "Confirmed"]) {
    const box = form.createCheckBox(name);
    box.addToPage(pdf.addPage(), { x: 100, y: 600, width: 30, height: 30 });
    if (name === "Consent") box.enableRequired();
    if (name === "Confirmed") box.check();
  }
  const page = await browser.newPage({
    viewport: { width, height: 844 }, isMobile: width < 500, hasTouch: width < 500,
  });
  page.setDefaultTimeout(6000);
  try {
    await page.goto(base);
    await page.locator("#pdf-file").setInputFiles({
      name: "checkboxes.pdf", mimeType: "application/pdf", buffer: Buffer.from(await pdf.save()),
    });
    const next = page.locator("#next-blank");
    await next.waitFor();
    assert.equal(await next.innerText(), "Next blank (1)");
    await page.locator("#review").click();
    const search = page.locator("#review-search");
    const matches = page.locator("#review-list button:visible");
    await search.fill("CHECKED");
    assert.match(await matches.innerText(), /Confirmed/);
    await search.fill("page 2 unchecked");
    assert.match(await matches.innerText(), /Consent/);
    await page.locator("#review-close").click();
    if (width < 500) await next.tap();
    else await next.click();
    await page.waitForFunction(() => document.activeElement.dataset.field === "Consent");
    const consent = page.locator("[data-field=Consent]");
    assert.equal(await consent.isChecked(), false);
    await consent.check();
    assert.equal(await next.isDisabled(), true);
    const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#save").click()]);
    const saved = (await PDFDocument.load(readFileSync(await download.path()))).getForm();
    assert(saved.getCheckBox("Consent").isChecked());
    assert.equal(saved.getCheckBox("Optional").isChecked(), false);
    assert(saved.getCheckBox("Confirmed").isChecked());
    receipt.checks["required_checkbox_" + width] = "pass";
  } finally {
    await page.close();
  }
}
async function checkFillForm(browser, base, width) {
  const mobile = width < 500;
  const page = await browser.newPage({
    viewport: {width, height: 844}, isMobile: mobile, hasTouch: mobile,
  });
  page.setDefaultTimeout(6000);
  const act = async locator => mobile ? locator.tap() : locator.click();
  const modal = page.locator("#fill-dialog");
  const email = modal.getByLabel(/contact email/i);
  const inline = page.locator("[data-field=contact_email]");
  const leaks = [];
  page.on("request", r => {
    if (r.method() !== "GET" || r.url().includes("riverwatch")) leaks.push(r.method());
  });
  try {
    await page.goto(base);
    await page.locator("#pdf-file").setInputFiles(file);
    if (mobile) {
      await page.locator("#review").waitFor();
      await act(page.locator("#more-actions"));
      await act(page.locator("[data-open-apps]"));
      const menu=page.locator("#app-navigation");
      await menu.waitFor();
      const fits=()=>menu.evaluate(el=>el.scrollWidth<=el.clientWidth && el.scrollLeft===0);
      assert(await fits());
      await capture(page,{path: output + "/apps-home-" + width + ".png"});
      await act(menu.locator('[data-scope="all"]'));
      assert(await fits());
      await act(menu.locator("[data-close-apps]"));
    }
    await act(page.locator("#next-blank"));
    const zoom = await page.locator("#zoom-label").innerText();
    const buttons = await page.locator(".context-options button:visible").evaluateAll(
      nodes=>nodes.map(el=>el.getBoundingClientRect().toJSON()),
    );
    assert(buttons.every(box=>box.right<=width+1 && box.height>=44 && box.y===buttons[0].y));
    await act(page.locator("#fill-form"));
    assert.equal(await modal.locator("#fill-list :is(input,textarea,select)").count(),11);
    assert.equal(await modal.getByLabel(/read.only/i).count(),0);
    assert(await modal.evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert(await email.evaluate(el=>parseFloat(getComputedStyle(el).fontSize)>=16));
    assert(await modal.locator("label").evaluateAll(rows=>rows.every(el=>el.offsetHeight>=44)));
    const pickerHeights = await modal.locator("select").evaluateAll(nodes=>nodes.map(el=>el.offsetHeight));
    assert(pickerHeights.every(height=>height>=44), "Native pickers too small: "+pickerHeights);
    assert.deepEqual(await page.locator("#fill-page option").allTextContents(), ["Page 1", "Page 2"]);
    await email.fill("cancel@example.invalid");
    await act(page.locator("#fill-next"));
    const note = modal.locator('[data-draft="case_note"]');
    await note.fill("Discard this draft");
    await page.keyboard.press("Escape");
    assert.equal(await inline.inputValue(),"");
    assert.equal(await modal.locator("input").count(),0);
    await act(page.locator("#fill-form"));
    await email.fill("riverwatch@example.invalid");
    await modal.locator("textarea").fill("A fictional trip.\nA second line.");
    await capture(page,{path:output+"/fill-"+width+".png"});
    await act(modal.locator("label.fill-choice").first());
    await act(modal.locator('input[value="InPerson"]'));
    await modal.locator("#fill-list select").first().selectOption("Evening");
    await modal.locator("select").last().selectOption("Follow-up");
    await modal.locator("select").last().scrollIntoViewIfNeeded();
    await capture(page,{path:output+"/fill-choices-"+width+".png"});
    assert.equal(await inline.inputValue(),"");
    await act(page.locator("#fill-next"));
    assert.equal(await note.inputValue(), "Editable even after drawing");
    await note.fill("A fictional page two note");
    await act(page.locator("#fill-prev"));
    assert.equal(await email.inputValue(), "riverwatch@example.invalid");
    assert(await modal.locator('input[value="InPerson"]').isChecked());
    assert.equal(await modal.locator("#fill-list select").first().inputValue(), "Evening");
    await act(page.locator("#fill-review"));
    assert.equal(await modal.locator("#fill-list button").count(), 7);
    assert.doesNotMatch(await modal.innerText(), /riverwatch|fictional page two/);
    await capture(page,{path:output+"/draft-review-"+width+".png"});
    await act(modal.locator("#fill-list button").filter({hasText:"Page 2"}));
    assert.equal(await note.inputValue(), "A fictional page two note");
    assert.equal(await note.evaluate(node=>node===document.activeElement),true);
    assert.equal(await inline.inputValue(),"");
    await act(page.locator("#fill-apply"));
    assert.equal(await inline.inputValue(),"riverwatch@example.invalid");
    assert.equal(await page.locator("#zoom-label").innerText(),zoom);
    await act(page.locator("#undo:visible, #undo-mobile:visible"));
    assert.equal(await inline.inputValue(),"");
    assert.equal(await page.locator("[data-field=subscribe]").isChecked(),false);
    await act(page.locator("#fill-form"));
    await act(page.locator("#fill-next"));
    assert.equal(await note.inputValue(), "Editable even after drawing");
    await act(page.locator("#fill-cancel"));
    await act(page.locator("#redo:visible, #redo-mobile:visible"));
    const [download] = await Promise.all([page.waitForEvent("download"),act(page.locator("#save"))]);
    const bytes = readFileSync(await download.path());
    writeFileSync(output+"/fill-"+width+".pdf",bytes);
    const form = (await PDFDocument.load(bytes)).getForm();
    assert.equal(form.getTextField("contact_email").getText(),"riverwatch@example.invalid");
    assert.equal(form.getTextField("case_note").getText(), "A fictional page two note");
    assert.equal(form.getTextField("immutable_id").getText(),"SYNTH-LOCK-001");
    assert.match(form.getTextField("comments").getText(),/A second line/);
    assert(form.getCheckBox("subscribe").isChecked());
    assert.equal(form.getRadioGroup("contact_method").getSelected(),"InPerson");
    assert.deepEqual(form.getDropdown("delivery_window").getSelected(),["Evening"]);
    assert.deepEqual(form.getDropdown("document_type").getSelected(),["Follow-up"]);
    await page.locator("#pdf-file").setInputFiles({
      name:"fictional-form.pdf", mimeType:"application/pdf", buffer:bytes,
    });
    await page.waitForFunction(()=>document.querySelector("#filename").textContent==="fictional-form.pdf");
    await act(page.locator("#fill-form"));
    assert.equal(await email.inputValue(),"riverwatch@example.invalid");
    assert.equal(await modal.locator('input[value="InPerson"]').isChecked(),true);
    await page.locator("#fill-page").selectOption({label:"Page 2"});
    assert.equal(await note.inputValue(),"A fictional page two note");
    receipt.checks["multipage_draft_" + width] = "pass";
    await act(page.locator("#fill-cancel"));
    await act(page.locator("#review"));
    await act(page.locator("#review-pages"));
    const rows = page.locator("#pages-list button");
    assert.equal(await rows.count(),4);
    assert.match(await rows.first().innerText(),/9 fields/);
    assert.match(await rows.last().innerText(),/No fields/);
    await page.locator("#pages-list canvas").nth(3).waitFor();
    assert(await page.locator("#pages-list").evaluate(el=>el.scrollWidth<=el.clientWidth));
    await capture(page,{path: output + "/pages-" + width + ".png"});
    await act(rows.nth(2));
    await page.locator('#page[data-rendered="2"]').waitFor();
    await page.keyboard.press("k");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await page.locator('[data-kind="tick"]').waitFor();
    await act(page.locator("#undo:visible, #undo-mobile:visible"));
    assert.equal(await page.locator('[data-kind="tick"]').count(),0);
    await act(page.locator("#redo:visible, #redo-mobile:visible"));
    await act(page.locator("#more-actions"));
    await act(page.locator("#browse-pages"));
    assert.match(await rows.nth(2).innerText(),/1 mark/);
    assert(await rows.nth(2).evaluate(el=>el===document.activeElement));
    await act(rows.last());
    await page.locator('#page[data-rendered="3"]').waitFor();
    await act(page.locator("#more-actions"));
    await act(page.locator("#browse-pages"));
    await page.keyboard.press("Escape");
    assert.equal(await rows.count(),0);
    assert(await page.locator("#more-actions").evaluate(el=>el===document.activeElement));
    receipt.checks["browse_pages_"+width]="pass";
    assert.deepEqual(leaks,[]);
    receipt.checks["large_form_"+width]={status:"pass",pickerHeights};
  } finally {
    await page.close();
  }
}
try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const base =
    process.env.PAPERWORK_ORIGIN ||
    `http://127.0.0.1:${server.address().port}`;
  receipt.url = base;
  receipt.driver_sha = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const identity = await fetch(new URL("/build.json", base), {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(identity.status, 200);
  const build = await identity.json();
  assert.equal(build.app, "paperwork");
  assert.match(build.sha, /^[0-9a-f]{40}$/);
  receipt.source_sha = build.sha;
  // This module owns SIGINT/SIGTERM/SIGHUP teardown for both browser engines.
  const launchOptions = {
    headless: true,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  };
  // Chrome 159 crashes on a plain PDF iframe in headless print preview.
  // Retain both print calls and compare the resulting frame bytes with Save PDF.
  const preview = process.env.PAPERWORK_PRINT_PREVIEW === "1";
  receipt.browser_print_preview_requested = preview;
  const browser = await launchBrowser(chromium, {
    args: preview ? ["--mute-audio"] : ["--mute-audio", "--disable-print-preview"],
    ...launchOptions,
    ...(process.env.PLAYWRIGHT_CHROMIUM
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM }
      : { channel: "chrome" }),
  });
  receipt.browser = browser.version();
  // One owned WebKit process. Each journey opens its own isolated context.
  let phoneBrowser;
  const getPhoneBrowser = () => (phoneBrowser ??= launchBrowser(webkit, {
    ...launchOptions,
    ...(process.env.PLAYWRIGHT_WEBKIT
      ? { executablePath: process.env.PLAYWRIGHT_WEBKIT }
      : {}),
  }));
  if (process.env.PAPERWORK_REPLACEMENT_ONLY !== "1") await checkAll(browser, base, getPhoneBrowser);
  await checkReplacementRecovery(browser, base, "desktop", {
    viewport: { width: 1440, height: 900 },
  });
  const replacementPhone = await getPhoneBrowser();
  if (process.env.PAPERWORK_REPLACEMENT_ONLY !== "1") {
    await checkRequiredBox(browser, base, 1440);
    await checkRequiredBox(replacementPhone, base, 390);
    await checkFillForm(browser, base, 1440);
    await checkFillForm(replacementPhone, base, 390);
    await checkFillForm(browser, base, 320);
  }
  await checkReplacementRecovery(replacementPhone, base, "phone", {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  console.log(JSON.stringify(receipt, null, 2));
} catch (error) {
  receipt.failure = error.stack;
  if (activePage) {
    // A blocked renderer must not keep failure diagnostics ahead of teardown.
    try {
      receipt.state = await withTimeout(() => activePage.evaluate(() => ({
        status: document.querySelector("#status").textContent,
        page: document.querySelector("#page").outerHTML.slice(0, 400),
        selection: document.querySelector("#page-number").value,
      })));
      await withTimeout(() => capture(activePage, { path: output + "/failure.png" }));
    } catch (diagnosticError) {
      receipt.diagnostics_unavailable =
        diagnosticError?.message || String(diagnosticError);
    }
  }
  console.error(error);
  process.exitCode = 1;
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
