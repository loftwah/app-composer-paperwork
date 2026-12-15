import {
  lstatSync,
  readFileSync,
  readdirSync,
  statfsSync,
  writeFileSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID, createHash } from "node:crypto";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const maxCapture = 128 * 1024 ** 2;

// Only unfinished PNG writes carry this identity. Completed evidence and
// PDFs never use the staging name. A reused PID is a reason to skip it.
export function captureStage(directory, bytes) {
  return join(
    directory,
    `.paperwork-png-${process.pid}-${randomUUID()}-${digest(bytes)}.tmp`,
  );
}

export function recoverCaptures(directory, { apply = false } = {}) {
  const recovered = [];
  if (
    typeof process.getuid !== "function" ||
    lstatSync(directory).isSymbolicLink()
  )
    return recovered;
  for (const name of readdirSync(directory)) {
    const match =
      /^\.paperwork-png-([1-9]\d{0,8})-([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})-([a-f0-9]{64})\.tmp$/.exec(
        name,
      );
    if (!match) continue;
    try {
      process.kill(Number(match[1]), 0);
      continue;
    } catch (error) {
      if (error.code !== "ESRCH") continue;
    }
    const path = join(directory, name);
    try {
      const stat = lstatSync(path);
      if (
        !stat.isFile() ||
        stat.uid !== process.getuid() ||
        stat.nlink !== 1 ||
        stat.size > maxCapture ||
        (stat.mode & 0o777) !== 0o600
      )
        continue;
      const bytes = readFileSync(path);
      if (
        !bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ||
        digest(bytes) !== match[3]
      )
        continue;
      if (apply) {
        const current = lstatSync(path);
        if (
          current.ino !== stat.ino ||
          current.dev !== stat.dev ||
          current.ctimeMs !== stat.ctimeMs
        )
          continue;
        unlinkSync(path);
      }
      recovered.push({ name, bytes: stat.size });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return recovered;
}

// Each checker runs in its own process. Count the actual PNG bytes, even
// when a later screenshot replaces an earlier one at the same path.
export function createCapture({
  limit = maxCapture,
  reserve = 2 * 1024 ** 3,
  space = statfsSync,
} = {}) {
  let written = 0;
  const inspected = new Set();
  return async (page, { path, ...options }) => {
    const directory = dirname(path);
    if (!inspected.has(directory)) {
      const reclaimed = recoverCaptures(directory, { apply: true });
      if (reclaimed.length)
        console.log("Recovered interrupted Paperwork PNG writes", reclaimed);
      inspected.add(directory);
    }
    const { bavail, bsize } = space(directory);
    if (bavail * bsize <= reserve || written >= limit)
      throw new Error(
        `Cannot capture ${path}. Check available space and the run limit.`,
      );

    const bytes = await page.screenshot({ ...options, type: "png" });
    const disk = space(dirname(path));
    if (
      written + bytes.length > limit ||
      disk.bavail * disk.bsize - bytes.length < reserve
    )
      throw new Error(
        `Cannot save ${path}. Run limit ${limit} bytes, free space reserve ${reserve} bytes.`,
      );

    // A failed write must leave a previous capture intact.
    const temporary = captureStage(directory, bytes);
    try {
      writeFileSync(temporary, bytes, { flag: "wx", mode: 0o600 });
      renameSync(temporary, path);
      written += bytes.length;
    } catch (error) {
      if (error.code !== "EEXIST") {
        try {
          unlinkSync(temporary);
        } catch (cleanupError) {
          if (cleanupError.code !== "ENOENT") throw cleanupError;
        }
      }
      throw error;
    }
  };
}

export const capture = createCapture();
