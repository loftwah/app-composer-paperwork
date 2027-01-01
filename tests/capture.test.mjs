import { PNG } from "pngjs";
import { spawnSync } from "node:child_process";
import { writeFileSync, symlinkSync, existsSync } from "node:fs";
import { captureStage, recoverCaptures } from "../scripts/lib/capture.mjs";

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCapture } from "../scripts/lib/capture.mjs";

test("capture counts PNG bytes across paths and leaves existing evidence intact", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "paperwork-budget-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let bavail = 12;
  const capture = createCapture({
    limit: 5,
    reserve: 8,
    space: () => ({ bavail, bsize: 1 }),
  });
  const path = join(root, "first.png");
  const page = {
    screenshot: async (options) => {
      assert.deepEqual(options, { fullPage: true, type: "png" });
      return Buffer.from("abc");
    },
  };
  await capture(page, { path, fullPage: true });
  await assert.rejects(
    capture(page, { path: join(root, "new.png"), fullPage: true }),
    /Run limit/,
  );
  await assert.rejects(
    capture({ screenshot: async () => Buffer.from("xyz") }, { path }),
    /Run limit/,
  );
  bavail = 8;
  await assert.rejects(capture({}, { path }), /available space/);
  bavail = 12;
  await assert.rejects(
    capture(
      {
        screenshot: async () => {
          bavail = 9;
          return Buffer.from("xy");
        },
      },
      { path },
    ),
    /free space/,
  );
  assert.equal(readFileSync(path, "utf8"), "abc");
  assert.deepEqual(readdirSync(root), ["first.png"]);
});

test(
  "next check recovers only a matching interrupted PNG from a dead owner",
  { skip: typeof process.getuid !== "function" },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), "paperwork-interrupted-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const helper = new URL("../scripts/lib/capture.mjs", import.meta.url).href;
    const bytes = PNG.sync.write(new PNG({ width: 1, height: 1 }));
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
 import {captureStage} from "${helper}";
 import {writeFileSync} from "node:fs";
 const bytes=Buffer.from("${bytes.toString("base64")}","base64");
 writeFileSync(captureStage(process.cwd(),bytes),bytes,{mode:0o600});
 process.kill(process.pid,"SIGKILL");
 `,
      ],
      { cwd: root },
    );
    assert.equal(result.signal, "SIGKILL");
    const [name] = readdirSync(root);
    const abandoned = join(root, name);
    const live = captureStage(root, bytes);
    writeFileSync(live, bytes, { mode: 0o600 });
    const changed = abandoned.replace(
      /-[a-f0-9]{64}.tmp$/,
      "-" + "0".repeat(64) + ".tmp",
    );
    writeFileSync(changed, "changed", { mode: 0o600 });
    const decoy = join(root, "keep.pdf");
    writeFileSync(decoy, "keep");
    const link = abandoned.replace(
      /-[a-f0-9]{64}.tmp$/,
      "-" + "1".repeat(64) + ".tmp",
    );
    symlinkSync(decoy, link);
    assert.deepEqual(recoverCaptures(root), [{ name, bytes: bytes.length }]);
    assert(existsSync(abandoned));
    // Keep this recovery check independent of host capacity. Exercise both
    // sides of the real default reserve with a single synthetic pixel.
    let bavail = 2 * 1024 ** 3;
    const capture = createCapture({ space: () => ({ bavail, bsize: 1 }) });
    const path = join(root, "new.png");
    await assert.rejects(capture({}, { path }), /available space/);
    assert(!existsSync(path));
    bavail += bytes.length;
    await capture(
      { screenshot: async () => bytes },
      { path },
    );
    assert(!existsSync(abandoned));
    assert.deepEqual(recoverCaptures(root, { apply: true }), []);
    for (const path of [live, changed, link, decoy]) assert(existsSync(path));
    assert.equal(readFileSync(decoy, "utf8"), "keep");
  },
);
