import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const redirect = readFileSync(
  new URL("../public/canonical.js", import.meta.url),
  "utf8",
);
test("the illustrated clip stays same-origin under Paperwork's private CSP", () => {
  const headers = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
  const csp = headers.split("\n").find((line) => line.includes("Content-Security-Policy:"));
  assert.match(csp, /(?:^|;)\s*media-src 'self';/);
  assert.match(csp, /(?:^|;)\s*connect-src 'self' blob:;/);
  assert.match(csp, /(?:^|:)\s*default-src 'none';/);
});
test("existing Workers page links retain their path, sample and fragment at the public domain", () => {
  let destination;
  const href =
    "https://composer-paperwork.loftwah.workers.dev/help.html?sample=lab&analytics=off&qa=domain#privacy";
  runInNewContext(redirect, {
    URL,
    location: {
      hostname: new URL(href).hostname,
      href,
      replace: (value) => {
        destination = value;
      },
    },
  });
  assert.equal(
    destination,
    "https://paperwork.loftwah.com/help.html?sample=lab&analytics=off&qa=domain#privacy",
  );
});
test("public, local and reproduced instances never navigate to the reference domain", () => {
  for (const href of [
    "https://paperwork.loftwah.com/",
    "http://localhost:4264/",
    "https://my-paperwork.example.workers.dev/",
    "https://composer-paperwork.loftwah.workers.dev.example/",
  ]) {
    runInNewContext(redirect, {
      URL,
      location: {
        hostname: new URL(href).hostname,
        href,
        replace: () => assert.fail("Unexpected reference navigation"),
      },
    });
  }
});

test("domain verification requires unchanged HTML with transformation protection", async () => {
  const { verifyStaticAssets } =
    await import("../scripts/verify-static-assets.mjs");
  const bytes = Buffer.from("<!doctype html><title>Paperwork</title>");
  const check = (body, cache) =>
    verifyStaticAssets({
      origin: "https://paperwork.loftwah.com",
      attempts: 1,
      assets: [{ path: "/", bytes, csp: true }],
      fetchImpl: async () =>
        new Response(body, {
          headers: {
            "Content-Security-Policy": "connect-src 'self'",
            "Cache-Control": cache,
          },
        }),
    });
  await check(bytes, "public, max-age=0, no-transform");
  await assert.rejects(
    check(bytes, "public, max-age=0"),
    /transformation protection missing/,
  );
  await assert.rejects(
    check(
      Buffer.concat([bytes, Buffer.from("<script>injected</script>")]),
      "no-transform",
    ),
    /SHA-256 differs/,
  );
});
test("release verification refuses a help page whose CSP blocks the motion study", async () => {
  const { verifyStaticAssets } = await import("../scripts/verify-static-assets.mjs");
  const bytes = Buffer.from("help");
  const check = (csp) => verifyStaticAssets({
    origin: "https://paperwork.loftwah.com", attempts: 1,
    assets: [{ path: "/help.html", bytes, csp: true, mediaCsp: true }],
    fetchImpl: async () => new Response(bytes, { headers: {
      "Content-Security-Policy": csp, "Cache-Control": "no-transform",
    } }),
  });
  await assert.rejects(check("default-src 'none'; connect-src 'self';"), /same-origin media CSP/);
  await check("default-src 'none'; connect-src 'self'; media-src 'self';");
});

test("large media may use the existing retry window without changing integrity checks", async () => {
  const { transferBudget, verifyStaticAssets } = await import("../scripts/verify-static-assets.mjs");
  const bytes = Buffer.alloc(4 * 1024 * 1024);
  assert.equal(transferBudget(bytes.length - 1, 75_000), 10_000);
  assert.equal(transferBudget(bytes.length, 75_000), 60_000);
  assert.equal(transferBudget(bytes.length, 8_200.5), 8_200);
  assert.equal(transferBudget(bytes.length, -1), 0);
  const calls = [];
  const results = await verifyStaticAssets({
    origin: "https://paperwork.loftwah.com", delayMs: 0,
    assets: [
      { path: "/small", bytes: Buffer.from("ok") },
      { path: "/large", bytes, type: "video/mp4" },
    ],
    fetchImpl: async (url, { signal }) => {
      assert.equal(signal.aborted, false);
      calls.push(url.pathname);
      if (url.pathname === "/small") return new Response("ok");
      const headers = { "content-type": "video/mp4" };
      return new Response(calls.length === 2 ? bytes.subarray(1) : bytes, { headers });
    },
  });
  assert.deepEqual(calls, ["/small", "/large", "/large"]);
  assert.deepEqual(results.map(r => r.attempt), [1, 2]);
});
