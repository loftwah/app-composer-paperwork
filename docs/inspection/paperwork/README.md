# A keyboard mark on a rotated PDF

20 December 2026 · [Open Paperwork](https://paperwork.loftwah.com/) · [Try a fictional form](https://paperwork.loftwah.com/?sample=lab) · [Watch the 19-second recording](rotated.webm) · [#77](https://github.com/loftwah/app-composer-paperwork/issues/77)

On a 270° page, pressing Enter could put a circle under a read-only PDF field. A reader draws the field on top, hiding part of the circle. Paperwork now checks nearby positions against native widgets and earlier marks before placing a circle, tick or signature from the keyboard. If all 25 positions are occupied, the original position and overlap warning still apply. Pointer placement stays where you aim.

In the recording, choose Solid before opening the fictional form. Fill the email address, place two marks, undo and redo, check Review, save, open the resulting file and check the email again. An independent browser replay also reopened both rotations and inspected the downloaded pages with Poppler. The 270° circle cleared the field. It crossed the printed reference label, and the tick touched the newsletter description. Paperwork cannot infer the intended target from text printed on the page. Select a mark and use the arrow keys to adjust it.

## Matched screens

| Screen | [Before](pre.json) · 4f6a457 | [After](live.json) · 42ca886 |
| --- | --- | --- |
| Open, light Chromium 1440 × 960 | [Before](pre-chromium1440-start.png) | [After](live-chromium1440-start.png) |
| More, light Chromium 320 × 844 | [Before](pre-chromium320-menu.png) | [After](live-chromium320-menu.png) |
| Editor, dark WebKit 390 × 844 | [Before](pre-webkit390-edit.png) | [After](live-webkit390-edit.png) |
| Help, dark WebKit 390 × 844 | [Before](pre-webkit390-help.png) | [After](live-webkit390-help.png) |

[Solid](solid.png) · [Forced colours](forced.png) · [Help](https://paperwork.loftwah.com/help) · [Release identity](https://paperwork.loftwah.com/build.json)

## What we checked

Paperwork has a single local user. [Maestro’s entry](https://composer.loftwah.com/paperwork) opened the independent editor with eight visible garden field controls in both engines. There is no embedded editor or separate signed-in role. The public catalogue and existing print-shop artwork stay in place. Help uses that press and document mark on a solid reading surface. In the editor the small mark leaves room for the filename and file state. Appearance switches never recolour the PDF.

| Surface and states | Observation |
| --- | --- |
| Home, Open, drop, Apps search, shortcuts, sample, import error, replacement and settings preview | Open dispatched a file chooser. Garden, completed, workshop and lab samples opened. The invalid settings message cleared after a valid file and focus returned to the summary. An invalid document preserved existing edits. A delayed settings fetch respected a theme chosen while loading. |
| Editor strip, phone history, focus, page bar and More | Select, Pen, shapes, Highlight, Eraser, Text, Tick, Circle and Signature kept the strip stable. Pinching took the page from 89% to 134% without leaving ink. Keyboard dismissal restored focus to More. At 320 × 422 the lower controls remained reachable by scrolling. |
| Native fields, Fill form, Review, thumbnails, properties, Find, selectable text and bookmarks | Checked form drafts, repeated fields, metadata, search hits and empty results, scan, clear and next blank. The rotated replay checked actual widget geometry within 1.1 CSS px at 90° and 270°, plus keyboard move, resize, undo and redo. |
| Signature picker, drawing pad and page marks | Checked invalid and transparent PNGs, draw, remove, single use, reuse, pointer preview, touch move and resize, Escape and a saved copy. An intentional pointer overlap still appears in Review. |
| Pages, selection, redaction, copy preview, discard and download | Chromium 320 and 1380 and WebKit 390 exercised extraction, combining, rotation, masking, preview and compact export. PyMuPDF independently examined the synthetic downloads. A slow 320 run needed a longer navigation and render wait. |
| Read, loading, unlock, long files, denial and return | Tested lazy page rendering, returning to the viewed page, password prompts, structural signature detection, 500 pages and rejection above the limit. No genuine certificate involved. |
| Save, completed link, print preparation, offline and recovery | Downloaded while offline after loading. Original bytes, pending edits and failed replacement survived. The full browser run recorded 45 checks and the independent PDF verifier passed 48. No document uploads. |
| Help, example and video | The garden example loaded and the original 768 × 960 help clip played past one second in both desktop Chromium and narrow WebKit. |

## Material and timing

Open, tool options, shortcuts, Signature, More and page navigation start opaque. On supported systems a small blur uses a 94% surface colour. The sheet, fields, previews, reading and dense dialogs stay solid. Solid follows the editor after reload. When storage was denied it still worked in the current tab. Chromium forced colours, increased contrast and reduced transparency disabled blur. Reduced motion leaves the material available and suppresses the export animation. WebKit used the opaque fallback. Visible editor buttons had accessible names in the inspected states.

We sampled screenshot pixels inside visible controls, taking the ink nearest the computed foreground and the most common background whose summed absolute RGB difference exceeded 180. The lowest sampled pair was 5.56:1 on orange. The zoom label was sampled before and after scrolling. These samples cover the listed controls only. The JSON files record ink, background and ratio. The blur field refers to the page bar style, even when that bar is hidden.

Three runs per width used the same four-page fixture and two zoom steps on one Mac. Each run advanced the workspace over 36 animation frames. Each JSON row records median and 95th percentile interval in ms, then final scroll distance in CSS pixels. The median of the three medians stayed at 16.7 ms for both Chromium widths and 15 ms for WebKit. WebKit’s slow tail rose from 18 ms to 21–25 ms during concurrent verification. No speedup claimed.

Reproduce with the [acceptance pack](../../../README.md#synthetic-acceptance-pack), [rotation replay](../../../scripts/rotated-fields-check.mjs), [touch](../../../scripts/touch-check.mjs), [signature](../../../scripts/signature-check.mjs) and [toolbar](../../../scripts/toolbar-check.mjs) scripts. For independent page inspection retain the disposable fixture downloads before the browser closes.

The phone widths and touch input were emulated. Spoken screen-reader output, physical input, native printer behaviour and first-time reader approval remain separate. See [#21](https://github.com/loftwah/app-composer-paperwork/issues/21) and [#27](https://github.com/loftwah/app-composer-paperwork/issues/27).
