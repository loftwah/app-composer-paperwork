# Paperwork

Keep PDF editing and signatures local to the browser. Use fictional fixtures.
Preserve source bytes, native field appearances and recovery after a failed open
or export. Changes to data handling, permissions or cost require Dean’s decision.

Verify the affected PDF journey using the [local acceptance fixture](tests/fixtures/paperwork-fixtures/).
Use [Paperwork’s product direction](PRODUCT.md) for decisions about the editor.
Paperwork owns its independent release. [Composer #264](https://github.com/loftwah/app-composer/issues/264) records scope and [#11](https://github.com/loftwah/app-composer/issues/11) records release evidence.

Keep the editor on Vite and package the finished static site with the pinned cf CLI in `edge`. Use `pnpm dev:worker` for a local preview and `pnpm run deploy` for an authorised release from clean pushed main.

## Choose the check for the change

| When changing | Open and run |
| --- | --- |
| Field editing, marks or export | Read [Synthetic acceptance pack](README.md#synthetic-acceptance-pack). Run `pnpm check`, `pnpm build`, then `node scripts/browser-check.mjs`. Inspect the downloaded PDF with the fixture verifier. |
| Mobile controls | Check [DESIGN.md](DESIGN.md) and [ACCESSIBILITY.md](ACCESSIBILITY.md). Use the touch replay in the acceptance pack and inspect the actual phone layout. |
| Packaging or delivery | Check [Run](README.md#run), the target in `edge/cloudflare.config.ts` and the guard in `scripts/deploy.mjs`. Match live `/build.json` and the affected journey to the released commit. |

Read the current checkout before relying on an earlier receipt. Paperwork and Composer release independently. Check the configured destination or source pin before reporting adoption.
