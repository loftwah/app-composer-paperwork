import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BROWSER_CHECK = fileURLToPath(
  new URL("../scripts/browser-check.mjs", import.meta.url),
);

// Keep the real identity request and owned listener in these tests. A fresh
// checkout has no built dist yet, so give each fake browser its own site.
async function testSite(t) {
  await mkdir("output", { recursive: true });
  const root = await mkdtemp(join(process.cwd(), "output", "paperwork-check-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fixture = "tests/fixtures/paperwork-fixtures";
  await mkdir(join(root, fixture), { recursive: true });
  await mkdir(join(root, "dist"));
  await mkdir(join(root, "public"));
  for (const file of ["public/_headers", fixture + "/expected-fields-example.json"])
    await copyFile(file, join(root, file));
  await writeFile(
    join(root, "dist/build.json"),
    JSON.stringify({ app: "paperwork", sha: "a".repeat(40) }),
  );
  return root;
}

const waitForFile = async (path, predicate = () => true, timeoutMs = 8000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const value = await readFile(path, "utf8");
      if (predicate(value)) return value;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${path}`);
};

test("browser-check releases owned resources and writes evidence on SIGINT", async (t) => {
  const root = await testSite(t);
  const ready = join(root, "ready");
  const closed = join(root, "closed");
  const evidence = join(root, "evidence");
  const completion = join(root, "completion.json");
  const fakeModule = join(root, "fake-playwright.cjs");

  // A deliberately tiny owned-browser stand-in: reaching goto proves the real
  // script started its listener and launched the browser, then it parks there.
  await writeFile(
    fakeModule,
    `const fs = require('node:fs');
     const browser = () => ({
       version: () => 'fake',
       newContext: async () => ({ newPage: async () => ({
         on() {},
         goto: async (url) => {
           fs.writeFileSync(${JSON.stringify(ready)}, url);
           return new Promise(() => {});
         },
       }) }),
       close: async () => fs.appendFileSync(${JSON.stringify(closed)}, 'chromium\\n'),
     });
     module.exports = {
       chromium: { launch: async () => browser() },
       webkit: { launch: async () => browser() },
     };`,
  );

  const unrelated = createServer((_req, res) => res.end("alive"));
  await new Promise((resolve) => unrelated.listen(0, "127.0.0.1", resolve));
  const unrelatedPort = unrelated.address().port;
  t.after(() => new Promise((resolve) => unrelated.close(resolve)));

  const child = spawn(
    process.execPath,
    [BROWSER_CHECK],
    {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PAPERWORK_ORIGIN: "",
        PLAYWRIGHT_MODULE: fakeModule,
        PAPERWORK_EVIDENCE: evidence,
        LOFTWAH_VALIDATION_COMPLETION: completion,
        LOFTWAH_VALIDATION_GENERATION: "test",
      },
    },
  );
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
  });
  const exited = once(child, "exit");
  const origin = await waitForFile(ready);
  // The owned server is live before the interrupt and accepts a request.
  const before = await fetch(origin, { signal: AbortSignal.timeout(2000) });
  assert.ok(before.status >= 100, "owned listener should be live before SIGINT");

  assert.equal(child.kill("SIGINT"), true);
  const [code, signal] = await exited;
  assert.equal(signal, null);
  assert.equal(code, 130, "conventional SIGINT exit code is preserved");

  assert.equal(await readFile(closed, "utf8"), "chromium\n");
  const receipt = JSON.parse(await readFile(join(evidence, "receipt.json"), "utf8"));
  assert.equal(receipt.interrupted, "SIGINT");
  const completionData = JSON.parse(await readFile(completion, "utf8"));
  assert.deepEqual(completionData, {
    version: 1,
    generation: "test",
    cleanup: "complete",
  });
  await assert.rejects(
    fetch(origin, { signal: AbortSignal.timeout(2000) }),
    "owned listener must be released",
  );
  assert.equal(
    await (await fetch(`http://127.0.0.1:${unrelatedPort}`)).text(),
    "alive",
    "an unrelated listener must keep running",
  );
});

test("browser-check drains owned cleanup when a check throws and failure diagnostics hang", async (t) => {
  const root = await testSite(t);
  const closed = join(root, "closed");
  const ready = join(root, "ready");
  const evidence = join(root, "evidence");
  const completion = join(root, "completion.json");
  const fakeModule = join(root, "fake-playwright.cjs");

  // The minimal page makes an early check throw, so control reaches the catch.
  // Its best-effort diagnostics then hang, as a blocked renderer would leave
  // page.evaluate()/screenshot() pending forever. Only bounded diagnostics let
  // the `finally` drain teardown; the bound below fails this test if they do not.
  await writeFile(
    fakeModule,
    `const fs = require('node:fs');
     const browser = () => ({
       version: () => 'fake',
       newContext: async () => ({ newPage: async () => ({
         on() {},
         goto: async (url) => {
           fs.writeFileSync(${JSON.stringify(ready)}, url);
         },
         title: async () => 'WRONG TITLE',
         evaluate: async () => new Promise(() => {}),
         screenshot: async () => new Promise(() => {}),
       }) }),
       close: async () => fs.appendFileSync(${JSON.stringify(closed)}, 'chromium\\n'),
     });
     module.exports = {
       chromium: { launch: async () => browser() },
       webkit: { launch: async () => browser() },
     };`,
  );

  const unrelated = createServer((_req, res) => res.end("alive"));
  await new Promise((resolve) => unrelated.listen(0, "127.0.0.1", resolve));
  const unrelatedPort = unrelated.address().port;
  t.after(() => new Promise((resolve) => unrelated.close(resolve)));

  const child = spawn(process.execPath, [BROWSER_CHECK], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      PAPERWORK_ORIGIN: "",
      PLAYWRIGHT_MODULE: fakeModule,
      PAPERWORK_EVIDENCE: evidence,
      LOFTWAH_VALIDATION_COMPLETION: completion,
      LOFTWAH_VALIDATION_GENERATION: "test",
    },
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
  });
  const exited = once(child, "exit");
  let timer;
  const [code, signal] = await Promise.race([
    exited,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("owned cleanup never drained")),
        10000,
      );
    }),
  ]).finally(() => clearTimeout(timer));

  assert.equal(signal, null);
  assert.equal(code, 1, "a thrown check keeps the conventional failure exit");
  assert.equal(await readFile(closed, "utf8"), "chromium\n");
  const receipt = JSON.parse(await readFile(join(evidence, "receipt.json"), "utf8"));
  assert.ok(
    typeof receipt.failure === "string" && receipt.failure.length > 0,
    "the original thrown check is still recorded",
  );
  assert.match(receipt.diagnostics_unavailable, /timed out/);
  const completionData = JSON.parse(await readFile(completion, "utf8"));
  assert.equal(completionData.cleanup, "complete");
  await assert.rejects(
    fetch(await readFile(ready, "utf8"), {
      signal: AbortSignal.timeout(2000),
    }),
    "owned listener must be released",
  );
  assert.equal(
    await (await fetch(`http://127.0.0.1:${unrelatedPort}`)).text(),
    "alive",
    "an unrelated listener must keep running",
  );
});
