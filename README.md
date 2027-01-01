# Paperwork

[Open Paperwork](https://paperwork.loftwah.com/). The reference deployment binds this custom domain; older Workers links open the same app and move browser pages to the public address.

One document. One editor. One finished PDF.

Fill ordinary PDF form fields, draw, highlight, type on scanned forms, add ticks and place a transparent signature PNG. Save or print a completed PDF. Documents and signatures stay in browser memory. No account, uploads, telemetry, server processing or automatic persistence.

## Run

Use the Node version in `.node-version` and the pnpm version in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm build` bundles the pinned PDF.js worker, rendering resources, pdf-lib, fontkit and local font. `pnpm check` runs strict TypeScript, formatting checks and focused real-PDF export tests. Use `pnpm lint` to include unused locals and parameters in the type check. Run `pnpm format:check` for the project and edge configuration, selected editor modules and release scripts listed in package.json. `pnpm exec vite preview --host 127.0.0.1 --port 4264` serves the built app. Vite builds the site first. Paperwork then adds the PDF resources and build identity. The `edge` workspace lets the pinned cf CLI package that completed directory with the Wrangler bundler. Running Vite a second time would erase those files.

Use `pnpm dev:worker` to test the static Worker on port 4265. Run `pnpm generate-types` to check both configuration files. After `pnpm build`, preview the upload with `pnpm --dir edge cf deploy --prebuilt --no-provision --dry-run`. The custom domain, compatibility date and 404 behavior live in `edge/cloudflare.config.ts`. The asset directory lives in `edge/wrangler.config.ts`.

Before the first edit, run `export PAPERWORK_FIRST_EDIT_AT=$(date -u +%FT%TZ)`. Carry that timestamp through retries. Allow 120 seconds through live verification of the changed task. The guard covers only part of that interval. Release from clean pushed main with `pnpm run deploy`. The release checks the static target and prepared bytes before upload, then compares the served assets and public metadata. To recover, revert the affected change on main and run the guarded release again.

## Use

Open a PDF, or Try a sample. Select fills native fields and moves additions. Pen, Highlighter, Eraser, Text, Tick, Circle and Signature work in the same session. Text, Tick and Circle stay active for repeated placement. Select, V or Escape exits. A pointer ghost previews the exact tick, text anchor, circle, brush tip or signature footprint that will be committed. Choose Signature to draw a signature, add a transparent PNG or paste one PNG with Ctrl+V or ⌘V. New stamps start Small and leave the picker after one placement by default. To stamp again, tick Reuse this drawing in this tab before choosing Use drawing. Reuse PNGs in this tab applies separately to imported files. The placed signature is selected immediately, ready to drag or resize with the corner handle. While Signature is active, dropping a PDF places the signature near the bottom right of page 1 and selects it for adjustment. A normal PDF drop opens the document for editing. Touch press-drag-release shows the full signature above the finger while the exact footprint stays on the page. Selection outlines hug the rendered text, tick, ring, ink or trimmed signature artwork, while the pick target stays finger-sized. Undo/Redo and page/zoom controls retain edits; a manual zoom survives page changes. The filename and a persistent Ready / Changes not downloaded / Creating PDF / PDF downloaded / PDF ready to print / Couldn’t finish state stay visible on phones. More keeps Help, keyboard shortcuts and field clearing within reach; focusing a field also exposes Clear field beside the tool options. On phones More also contains Print, Apps and theme; Open, Save and Undo/Redo remain visible. The tool strip stays in place: ink and restyle controls appear only when relevant, and switching tools does not change the toolbar height or move the PDF. Shortcuts also opens with ? outside fields. Save PDF downloads `-completed.pdf`. Print creates that same completed PDF and hands it to the browser PDF reader, with an explicit open-to-print fallback; it does not claim that a physical printer produced a page.

The [Linkarooie workshop ballot](https://paperwork.loftwah.com/?sample=workshop) comes with five editable fields for two initial counts, the reason and the two counts after a new event. [Run the matching Academy lesson](https://maestro.loftwah.com/depot-academy/linkarooie.html#ci). Regenerate the file with `node scripts/moss-workshop-ballot.mjs DIAGRAM.png public/examples/moss-workshop-ballot.pdf` using the [pinned event-trays v1 picture](https://github.com/loftwah/app-composer/blob/fe055fee738e29d75a7540b893e6b338a616dcff/public/diagrams/event-trays/linkarooie-trays-v1.png).

Choose Read to scroll through your pages with edits in place. Use the page menu, wide-screen thumbnails or Find to navigate. Edit this page takes you to the visible page in the editor. Close returns to your original position. Neither action saves or discards your edits.

Choose Pages to build a separate PDF with your edits. Add PDFs or images, rotate, move, duplicate or remove pages, then download the whole list or a range. Standard copies keep plain pages as PDF content and render annotated pages as images. Compact and redacted copies render every included page as an image. This page selects a single thumbnail for export. Explicit ranges follow the selected pages through moves. Preview renders the generated PDF and shows its size. Redaction applies only to the copy, which opens for review before download. Check every occurrence in the downloaded file before sharing. Save PDF keeps the original document structure and native fields.

In More → Find text & bookmarks (Ctrl/⌘ F outside a field), search the original PDF text across pages. Select a result to see its position on the page. Clear the search to see internal bookmarks, or choose Read page as text to copy a passage. Search shows up to 200 matches. Scans need an existing text layer. The highlight estimates the position within a line and stays out of downloads.

More → Save page as PNG downloads the current page with your edits. Use Save PDF to keep the whole document and its editable fields.

In Review PDF, search for a label, mark, status or exact page number. Try `page 2 blank` to find empty fields on the second page. Press Enter to focus the first match, then Enter again to go to it. Search stays in this tab and excludes your answers.

Added objects remain individually editable in this session. After saving, they are ordinary page content; native PDF fields remain editable on reopening. Download before closing: nothing is silently saved.

More → Document properties shows title, author, subject and keywords for editing, with creator/producer/date/custom/XMP details for inspection. Apply is one Undo/Redo step; Cancel or Escape discards the dialog draft. Save/Print includes applied metadata, including Unicode text. Unedited metadata is preserved. Changed properties remove the conflicting document XMP packet; Clear properties also clears the document Info dictionary. Only newly unreferenced metadata objects are purged, preserving objects shared with pages. This is document property editing, not page redaction or removal of attachments/metadata elsewhere in the file.

Supports AcroForm text/multiline/check/radio/dropdown/list fields; read-only and max-length constraints; flat/scanned pages; mixed sizes, crop boxes and cardinal rotations. Up to 30 MB, 100 pages, 2,000 widgets and 3,000 additions, with bounded canvas and ink sizes. Encrypted, certificate-signed and longer PDFs open for reading and search only, up to 500 pages and 30 MB. PDF.js handles password entry locally. Paperwork does not verify certificate signatures. XFA forms are unsupported. The bundled font supports Latin and extended Latin, not every writing system. Unsupported text fails export with edits retained. A changed field keeps its declared point size unless the bundled font no longer fits the widget, in which case the appearance is reduced to fit so list rows and text stay inside the box. Changed widgets also gain the Print flag when the source omitted it, so a completed value is not silently left off the paper copy. This is visual signing; no certificate or identity workflow.

## Independent mini-app contract

`app.manifest.json` declares contract/data version 1, static-assets runtime, no data capabilities and title/introduction/theme configuration. `public/paperwork.json` is the only host configuration. It never contains files, signatures, credentials or executable instructions. App Composer links the independently deployed app and offers a configuration specification; it does not own document data or provide a PDF backend.

Configuration is validated at startup. Missing/invalid configuration keeps the default editor. To reproduce an instance, clone the exact source pin recorded in Composer, prepare `public/paperwork.json`, build and release to a separately reviewed target. Changing title/introduction/theme changes the interface only.

## Synthetic acceptance pack

The owner-supplied v1 pack is preserved byte-for-byte under `tests/fixtures/paperwork-fixtures/`, including generator, expectations, verifier and transparent **DEMO SIGNATURE**. It is the principal four-page acceptance document, covering 11 native fields, mixed overlays, 90-degree rotation and an image-only scan. `pnpm samples` regenerates the smaller fictional onboarding examples; production builds do not rewrite source fixtures.

```sh
python tests/fixtures/paperwork-fixtures/verify_output.py --fixture-only
node scripts/browser-check.mjs
# With the built site running on port 4264
node scripts/check-reader.mjs
node scripts/check-read-only.mjs
# Verify the temporary page copies with PyMuPDF before the browser closes.
PAPERWORK_PYTHON=python node scripts/check-pages.mjs
python tests/fixtures/paperwork-fixtures/verify_output.py \
  --completed output/acceptance/paperwork-lab-interactive-mixed-completed.pdf \
  --expected-values tests/fixtures/paperwork-fixtures/expected-fields-example.json \
  --report output/acceptance/verification.json
```

Verifier dependencies: pypdf, PyMuPDF, Pillow and NumPy. Browser checks use the installed Chrome and Playwright WebKit. On the shared development host, run the browser command through Woodhouse's existing host-validation lane. `PAPERWORK_ORIGIN` selects a live release; `PAPERWORK_EVIDENCE` selects the owned ignored output directory. The script downloads the actual edited PDF, reopens it via the public UI, checks negative-file recovery, verifies print receives the same completed bytes, and checks network/storage. It closes its own browsers and HTTP server on success and failure. The unchanged source must fail completed-document checks.

The browser receipt records the build's `source_sha` from `/build.json` separately from the checkout running the test (`driver_sha`). Both Print actions run with Chrome's preview disabled by default. Headless Chrome 159 crashed even with a one-page PDF outside the editor. The test compares each print frame with its saved PDF. To investigate the browser crash, set `PAPERWORK_PRINT_PREVIEW=1` for that command. Neither mode proves a physical print.

The supplied verifier's ROI differences establish changed pixels, not exact object fidelity. Pair it with PDF.js and independent MuPDF/Poppler renders and inspect rotation, transparency and source preservation. Physical-device, OS print-dialog and unfamiliar-human acceptance remain separate from automation.

[Contributing](CONTRIBUTING.md) · [Accessibility](ACCESSIBILITY.md) · [Security](SECURITY.md) · [MIT licence](LICENSE)

Continuous mobile input regression (native Chromium touch events, including two-finger zoom and PNG move/resize): `PAPERWORK_ORIGIN=https://paperwork.loftwah.com node scripts/touch-check.mjs`. Without an origin override, start the built preview on 127.0.0.1:4264 first. This tests the browser input pipeline; it does not establish physical iPhone or stylus acceptance.

Focused signature interaction regression (two fictional transparent signatures, floating picker, large preview, desktop/mouse and phone/touch press-drag-release, keyboard/Escape, page boundaries, different pages and zoom levels, layout stability, print bytes and reopen): `node scripts/signature-check.mjs`. It starts its own built `dist` server unless `PAPERWORK_ORIGIN` is set and writes screenshots plus `signature-receipt.json` under `output/signature-check/`. Run `pnpm build` first.

Toolbar/options stability regression (Eraser, Tick and every other tool share one fixed options height at desktop and phone widths; the PDF and page bar stay put; page controls and scrolling both work): `node scripts/toolbar-check.mjs`. It starts its own built `dist` server unless `PAPERWORK_ORIGIN` is set and writes screenshots plus `toolbar-receipt.json` under `output/toolbar-check/`.

Native-widget rotation regression: `PAPERWORK_ORIGIN=https://paperwork.loftwah.com node scripts/rotated-fields-check.mjs`. It derives 90°/270° variants from the unchanged owner corpus in memory, checks every native widget's actual browser bounds against the PDF viewport, and inspects downloaded field values. The file picker receives the generated bytes directly. No temporary source PDFs are written.

Awkward-widget interoperability check: `pnpm build && node scripts/awkward-fields-check.mjs` uses the synthetic [fixtures](tests/fixtures/interop-264/) for a text field without the Print flag, a rotated `/MK` widget, custom check-box art, oversized choice point sizes and a minimal XFA carrier. It edits and saves through the public UI, verifies the downloaded structure, reopens it, and confirms the XFA refusal and damaged-file recovery. It does not prove physical printing or an OS print dialog.

Print-shop artwork: the original master, generation prompt and export provenance are in [artwork/](artwork/). The original Paperwork document icon and other apps’ identities are retained.

## Search and sharing

The committed `site.json` owns the reference public origin. The build emits static canonical, Open Graph/X tags, a truthful application schema, robots.txt and a two-page sitemap. Sample/query URLs canonicalise to the clean home page. Fictional example downloads have an HTTP noindex directive. The public 1200×630 PNG card reuses the print-shop artwork; its editable SVG and exact input/export provenance are in `artwork/`.

A reproduced instance removes the reference `site.json` and builds as noindex until its owner declares a clean HTTPS origin there. Set that origin only after reviewing the instance's deployment target. The release guard fetches the actual metadata and PNG with Googlebot, Twitterbot, Facebook and LinkedIn user agents, checks the PNG bytes/dimensions/type and rejects missing/generic cards, canonical drift or blocked public pages. These HTTP checks do not establish a provider's cached preview, Google indexing or search ranking.
