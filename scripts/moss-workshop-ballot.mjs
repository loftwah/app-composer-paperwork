import { readFile, writeFile } from "node:fs/promises";
import { PDFDocument, PDFHexString, PDFName, StandardFonts, rgb } from "pdf-lib";

const [diagramPath, output] = process.argv.slice(2);
if (!diagramPath || !output) throw new Error("Usage: node scripts/moss-workshop-ballot.mjs DIAGRAM.png WORKSHEET.pdf");
const document = await PDFDocument.create();
const page = document.addPage([595, 842]);
const regular = await document.embedFont(StandardFonts.Helvetica);
const bold = await document.embedFont(StandardFonts.HelveticaBold);
const ink = rgb(.07,.10,.18);
const quiet = rgb(.29,.33,.42);
const violet = rgb(.31,.28,.64);
const fieldFill = rgb(.959,.97,.99);

function text(value, x, y, size, font = regular, color = ink) {
  page.drawText(value, { x, y, size, font, color });
}
function rule(y) {
  page.drawLine({start:{x:46,y},end:{x:549,y},thickness:1,color:rgb(.75,.79,.88)});
}
const form = document.getForm();
function answer(name, caption, x, y, width, maxLength = 3) {
  text(caption, x, y + 37, 11, bold);
  const field = form.createTextField(name);
  field.setMaxLength(maxLength);
  const accessibleName = name.endsWith("_guess") ? caption + " prediction"
    : name.endsWith("_transfer") ? caption + " fresh case" : caption;
  field.acroField.dict.set(PDFName.of("TU"), PDFHexString.fromText(accessibleName));
  field.addToPage(page, {x,y,width,height:31,textColor:ink,backgroundColor:fieldFill,borderColor:violet,borderWidth:1,font:regular});
}
const edition = new Date("2026-12-06T00:00:00Z");
document.setCreationDate(edition);
document.setModificationDate(edition);
document.setTitle("Who stole Moss’s click? – Workshop ballot");
document.setSubject("Editable teaching fixture adapted from event-trays v1");
text("DEPOT ACADEMY  /  LINKAROOIE ENTERPRISE",46,794,11,bold,violet);
text("Who stole Moss’s click?",46,746,32,bold);
text("Read the four receipts. Predict the daily counts before you run the check.",46,709,13);
const diagram = await document.embedPng(await readFile(diagramPath));
const figure = diagram.scaleToFit(503,230);
page.drawImage(diagram,{x:46,y:459,width:figure.width,height:figure.height});
text("Fern receives A, A and B. Moss receives A.",46,439,11,regular,quiet);
rule(418);
text("Your prediction",46,389,19,bold);
answer("fern_guess","Fern",46,323,97);
answer("moss_guess","Moss",167,323,97);
answer("reason","Why?",46,252,503,140);
rule(228);
text("Fresh case",46,201,19,bold);
text("Fern receives a new event C. Moss’s A is unchanged. Predict again.",46,176,13);
answer("fern_transfer","Fern",46,105,97);
answer("moss_transfer","Moss",167,105,97);
text("Synthetic exercise  /  Event trays recipe v1",46,52,10,regular,quiet);
text("maestro.loftwah.com/depot-academy/linkarooie.html",46,36,10,regular,quiet);
await writeFile(output,await document.save());
