# Paperwork

Keep PDF editing and signatures local to the browser. Use fictional fixtures.
Preserve source bytes, native field appearances and recovery after a failed open
or export. Changes to data handling, permissions or cost require Dean’s decision.

Verify the affected PDF journey using the [local acceptance fixture](tests/fixtures/paperwork-fixtures/).
Use [Paperwork’s product direction](PRODUCT.md) for decisions about the editor.
Paperwork owns its independent release. [Composer #264](https://github.com/loftwah/app-composer/issues/264) records scope and [#11](https://github.com/loftwah/app-composer/issues/11) records release evidence.

Keep the editor on Vite and package the finished static site with the pinned cf CLI in `edge`. Use `pnpm dev:worker` for a local preview and `pnpm run deploy` for an authorised release from clean pushed main.
