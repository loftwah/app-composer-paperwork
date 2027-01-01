// MIT. Local-only release from reviewed clean pushed main to the declared static target.
// The monotonic release clock spans qualification, upload and exact live identity.
// SLA breaches and failures are recorded in a private, redacted .release receipt.
import { deepStrictEqual } from "node:assert";
import config from "../edge/cloudflare.config.ts";
import bundler from "../edge/wrangler.config.ts";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { verifyStaticAssets } from "./verify-static-assets.mjs";
import { verifySeo } from "./verify-seo.mjs";
import { sharePath } from "./seo.mjs";
import {
  COMPOSER_LIMIT_MS,
  createGitHubAdapter,
  createReleaseRun,
} from "./lib/release-timing.mjs";

const REPO = "loftwah/app-composer-paperwork";
const run = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: "utf8", ...options });
const git = (args) => run("git", args).trim(),
  sha = git(["rev-parse", "HEAD"]);
function guard() {
  if (
    git(["branch", "--show-current"]) !== "main" ||
    git(["rev-parse", "origin/main"]) !== sha ||
    git(["rev-parse", "HEAD"]) !== sha ||
    git(["status", "--porcelain"])
  )
    throw Error("Release requires clean reviewed pushed main.");
  deepStrictEqual(
    config,
    {
      accountId: "1003dc1d93af0ebea56b2f1252f89627",
      worker: {
        name: "composer-paperwork",
        compatibilityDate: "2026-10-24",
        workersDev: true,
        previewUrls: false,
        assets: { notFoundHandling: "404-page" },
        domains: ["paperwork.loftwah.com"],
      },
    },
    "Unexpected target or metered runtime configuration.",
  );
  deepStrictEqual(bundler, { assetsDirectory: "../dist" });
}
guard();

let github = null;
try {
  github = createGitHubAdapter({ repo: REPO });
} catch (error) {
  console.error(
    "Delivery SLA reporting is unavailable; a redacted pending event will be queued. " +
      error.message,
  );
}
const release = createReleaseRun({
  repo: REPO,
  project: "app-composer-paperwork",
  sha,
  releasePath: "scripts/deploy.mjs",
  kind: "worker-static-assets",
  receiptDir: ".release/timing",
  limitMs: COMPOSER_LIMIT_MS,
  targetMs: COMPOSER_LIMIT_MS,
  firstEditAt: process.env.PAPERWORK_FIRST_EDIT_AT,
  github,
});

const pending = await release.flushPending();
if (pending.blocked || pending.remaining)
  console.error(
    `Delivery SLA: ${pending.remaining} redacted alert(s) queued in .release/timing/pending for retry on the next release run.`,
  );

const stage = async (name, work) => {
  const started = performance.now();
  const result = await release.stage(name, work);
  console.log(
    `Release gate passed: ${name} (${((performance.now() - started) / 1000).toFixed(1)}s)`,
  );
  return result;
};

const paths = [
  "/brand/launcher.js",
  "/brand/maestro-ink.svg",
  "/brand/launcher.css",
  "/brand/space-latin-20261018.woff2",
  "/brand/composer-icon-20261022b-96.png",
  ...["linkarooie", "herethere", "linkcheck", "hello", "carryforward"].map(
    (name) => `/brand/apps/${name}-small-20261018.webp`,
  ),
  "/brand/apps/ldraw-tile-fa7a2ab6171c-010cfbd2-r2-96.webp",
  "/brand/apps/ldraw-mark-03fbc34fa9f7.svg",
  "/build.json",
  "/",
  "/help.html",
  "/canonical.js",
  "/artwork/press-20261024.webp",
  "/artwork/garden-form-preview-20261128.webp",
  "/artwork/paper-bench-motion-20261114.webp",
  "/artwork/paper-bench-motion-20261114.mp4",
  sharePath,
  "/icons/paperwork-48-20261024.png",
  "/icons/paperwork-180-20261024.png",
  "/sitemap.xml",
  "/paperwork.json",
  "/app.manifest.json",
  "/examples/garden-form.pdf",
  "/examples/garden-completed.pdf",
  "/artwork/garden-boxes.png",
  "/artwork/garden-stamp.png",
  "/help.css",
];

let target = null;
try {
  console.log(`checking ${sha.slice(0, 12)}…`);
  await stage("dependency audit", () =>
    run("node", ["scripts/audit-dependencies.mjs"], { stdio: "inherit" }),
  );
  await stage("required checks", () =>
    run("pnpm", ["check"], { stdio: "inherit" }),
  );
  await stage("build", () => run("pnpm", ["build"], { stdio: "inherit" }));
  guard();
  // The built /build.json names the same source sha; the bounded readback of
  // those exact bytes below establishes exact live identity without a new gate.
  const checkedAssets = await stage("checked build identity", () => {
    const output = "edge/.cloudflare/output/v1";
    const worker = output + "/workers/default";
    const manifest = JSON.parse(readFileSync(output + "/config.json", "utf8"));
    deepStrictEqual(manifest.settings, { accountId: config.accountId });
    deepStrictEqual(manifest.buildContext, {
      isPreview: false,
      mode: "production",
    });
    deepStrictEqual(
      JSON.parse(readFileSync(worker + "/worker.config.json", "utf8")),
      config.worker,
    );
    const build = JSON.parse(readFileSync("dist/build.json", "utf8"));
    if (build?.app !== "paperwork" || build.sha !== sha)
      throw Error(
        "The checked build identity does not match the released source.",
      );
    return paths.map((path) => {
      const file = path === "/" ? "/index.html" : path;
      const bytes = readFileSync("dist" + file);
      if (!bytes.equals(readFileSync(worker + "/assets" + file)))
        throw Error("Prebuilt asset differs from checked site: " + file);
      return {
        path,
        bytes,
        ...(path.endsWith(".svg") ? { type: "image/svg+xml" } : {}),
        ...(path.endsWith(".png") ? { type: "image/png" } : {}),
        ...(path.endsWith(".webp") ? { type: "image/webp" } : {}),
        ...(path.endsWith(".mp4") ? { type: "video/mp4" } : {}),
        ...(path === "/" || path === "/help.html" ? { csp: true } : {}),
        ...(path === "/help.html" ? { mediaCsp: true } : {}),
      };
    });
  });

  const output = await stage("static-assets upload", () => {
    // cf reports deployed routes on stderr as well as stdout.
    const upload = spawnSync(
      "pnpm",
      [
        "--dir",
        "edge",
        "exec",
        "cf",
        "deploy",
        "--prebuilt",
        "--no-provision",
        "--message",
        "Paperwork " + sha,
      ],
      { encoding: "utf8" },
    );
    if (upload.error) throw upload.error;
    const transcript = upload.stdout + "\n" + upload.stderr;
    if (upload.status !== 0) {
      process.stderr.write(transcript);
      throw Error("Static upload failed.");
    }
    return transcript;
  });
  process.stdout.write(output);
  const urls = output.match(
    /https:\/\/composer-paperwork\.[a-z0-9-]+\.workers\.dev/g,
  );
  if (!urls?.length) throw Error("No verified static deployment URL returned.");
  if (!output.includes("paperwork.loftwah.com"))
    throw Error("The reviewed custom domain was not deployed.");
  const origin = "https://paperwork.loftwah.com";
  target = origin;
  const verified = await stage("served static assets", () =>
    verifyStaticAssets({ origin, assets: checkedAssets }),
  );
  console.log(
    JSON.stringify({
      sourceSha: sha,
      origin,
      processing: "browser-local",
      verifiedAssets: verified,
      verified: new Date().toISOString(),
    }),
  );

  const seo = await stage("served SEO metadata", () =>
    verifySeo({
      origin,
      imageBytes: readFileSync("dist" + sharePath),
    }),
  );
  console.log(JSON.stringify({ seo }));

  const receipt = await release.finish({
    status: "passed",
    target,
    liveRevision: sha,
  });
  console.log(
    JSON.stringify({
      timing: {
        status: receipt.status,
        totalMs: receipt.totalMs,
        firstEditToGuardStartMs: receipt.notes.firstEditToGuardStartMs ?? null,
        firstEditToLiveIdentityMs: receipt.notes.firstEditToLiveIdentityMs ?? null,
        receipt: `.release/timing/receipt-${receipt.runId}.json`,
      },
    }),
  );
  console.log(
    `release ${receipt.status}: ${(receipt.totalMs / 1000).toFixed(1)}s (target ${(receipt.targetMs / 1000).toFixed(0)}s, limit ${(receipt.limitMs / 1000).toFixed(0)}s)`,
  );
} catch (error) {
  await release.fail(error, { target });
  throw error;
}
