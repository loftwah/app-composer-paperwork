import { statfsSync, writeFileSync, renameSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

// Each checker runs in its own process. Count the actual PNG bytes, even
// when a later screenshot replaces an earlier one at the same path.
export function createCapture({
  limit = 128 * 1024 ** 2,
  reserve = 2 * 1024 ** 3,
  space = statfsSync,
} = {}) {
  let written = 0;
  return async (page, { path, ...options }) => {
    const { bavail, bsize } = space(dirname(path));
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
    const temporary = path + "." + randomUUID() + ".tmp";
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
