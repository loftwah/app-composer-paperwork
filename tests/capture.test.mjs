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
