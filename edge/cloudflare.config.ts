import { defineConfig } from "cf/config";

export default defineConfig({
  accountId: "1003dc1d93af0ebea56b2f1252f89627",
  worker: {
    name: "composer-paperwork",
    compatibilityDate: "2026-10-24",
    workersDev: true,
    previewUrls: false,
    assets: {
      notFoundHandling: "404-page",
    },
    domains: ["paperwork.loftwah.com"],
  },
});
