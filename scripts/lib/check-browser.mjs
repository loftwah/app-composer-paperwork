import { createOwnedCleanup, withTimeout } from "./owned-cleanup.mjs";

// Each viewport owns one browser, including its temporary download directory.
// Keep the pending launch reachable if the runner is interrupted during startup.
export async function withCheckBrowser(engine, check, timeoutMs = 120_000) {
  let launch;
  const owned = createOwnedCleanup(
    async () => {
      const browser = await launch?.catch(() => null);
      if (!browser) return;
      await browser.close();
      if (browser.isConnected())
        throw new Error("Check browser still connected");
    },
    { timeoutMs: 30_000 },
  );
  owned.install();
  try {
    launch = engine.launch({
      args:
        engine.name() === "chromium"
          ? ["--mute-audio", "--enable-automation"]
          : [],
      timeout: 15_000,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });
    const browser = await launch;
    return await withTimeout(() => check(browser), timeoutMs);
  } finally {
    await owned.clean().finally(owned.uninstall);
  }
}
