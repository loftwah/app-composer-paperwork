// Optional integration replay for reader and page checks. No real documents.
import { chromium } from "playwright";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { lstat } from "node:fs/promises";
import assert from "node:assert/strict";
import { withCheckBrowser } from "./lib/check-browser.mjs";

const mode = process.argv[2];
if (mode && process.send) {
  try {
    await withCheckBrowser(
      chromium,
      async (browser) => {
        const cdp = await browser.newBrowserCDPSession();
        const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
        const pid = processInfo.find((p) => p.type === "browser").id;
        const { arguments: flags } = await cdp.send(
          "Browser.getBrowserCommandLine",
        );
        assert(flags.includes("--mute-audio"));
        const profile = flags
          .find((f) => f.startsWith("--user-data-dir="))
          .split("=")[1];
        const page = await browser.newPage();
        await page.setContent(
          '<a download="fixture.pdf" href="data:application/pdf,fixture">Save</a>',
        );
        const [download] = await Promise.all([
          page.waitForEvent("download"),
          page.click("a"),
        ]);
        const path = await download.path();
        assert((await lstat(path)).isFile());
        assert((await lstat(profile)).isDirectory());
        process.send({ path, profile, pid });
        if (mode === "return") return;
        if (mode === "throw") throw new Error("injected");
        await new Promise(() => {});
      },
      mode === "timeout" ? 2000 : 20000,
    );
  } catch (error) {
    if (mode === "throw" && error.message === "injected") process.exitCode = 7;
    else if (
      mode === "timeout" &&
      error.message === "Step timed out after 2000ms."
    )
      process.exitCode = 8;
    else throw error;
  }
} else {
  const sentinel = createServer((_req, res) => res.end("alive"));
  sentinel.listen(0, "127.0.0.1");
  await once(sentinel, "listening");
  const origin = "http://127.0.0.1:" + sentinel.address().port;
  try {
    for (const [name, code] of Object.entries({
      return: 0,
      throw: 7,
      timeout: 8,
      SIGINT: 130,
      SIGTERM: 143,
      SIGHUP: 129,
    })) {
      const child = fork(new URL(import.meta.url), [name]);
      const exited = once(child, "exit");
      const deadline = setTimeout(() => child.kill("SIGTERM"), 40000);
      try {
        const [{ path, profile, pid }] = await Promise.race([
          once(child, "message"),
          exited.then(() => {
            throw new Error("Browser did not start");
          }),
        ]);
        if (name.startsWith("SIG")) child.kill(name);
        assert.deepEqual(await exited, [code, null]);
        assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
        for (const file of [path, profile])
          await assert.rejects(lstat(file), { code: "ENOENT" });
        assert.equal(await (await fetch(origin)).text(), "alive");
        console.log(
          name,
          code,
          "browser exited, download and profile absent, control alive",
        );
      } finally {
        clearTimeout(deadline);
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGTERM");
      }
    }
  } finally {
    sentinel.close();
    sentinel.closeAllConnections();
    await once(sentinel, "close");
  }
}
