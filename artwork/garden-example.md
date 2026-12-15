# Garden form worked example

The help page shows two regions of the actual saved PDF. The fictional source is
`public/examples/garden-form.pdf` from `scripts/sample.mjs`. The transparent
Alex Example stamp comes from the repository’s synthetic acceptance fixture,
`public/examples/demo-signature-transparent.png`. No personal files were used.

On 15 December 2026, Paperwork at 7aef9ed opened the garden sample in Chromium.
The notes were changed to “Water the seedlings.” Select checked the newsletter
box and Tick marked the printed hat box. On page two the large demo stamp was
placed inside the signature rectangle. Save PDF produced the file served as
`public/examples/garden-completed.pdf`. The samples open independently.

Render the two details with Poppler from the repository root.

```sh
pdftoppm -png -singlefile -f 1 -r 216 -x 90 -y 1665 -W 835 -H 370 public/examples/garden-completed.pdf public/artwork/garden-boxes
pdftoppm -png -singlefile -f 2 -r 180 -x 90 -y 1555 -W 610 -H 300 public/examples/garden-completed.pdf public/artwork/garden-stamp
```
