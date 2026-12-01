import type { OpenDocument } from "./document.ts";
export function safeText(text: string, font: OpenDocument["font"]) {
  const characters = new Set(font.getCharacterSet());
  if (
    [...text].some(
      (c) =>
        c !== "\n" &&
        c !== "\r" &&
        c !== "\t" &&
        !characters.has(c.codePointAt(0)!),
    )
  )
    throw Error(
      "This text includes a character our bundled font cannot save. Change that character; your edits are still here.",
    );
}
export function lines(
  text: string,
  width: number,
  size: number,
  font: OpenDocument["font"],
): string[] {
  const result: string[] = [];
  const fits = (value: string) => font.widthOfTextAtSize(value, size) <= width;
  for (const paragraph of text.replace(/\r/g, "").split("\n")) {
    let line = "";
    for (const token of paragraph.match(/[ \t]*[^ \t]+|[ \t]+$/gu) ?? []) {
      if (fits(line + token)) {
        line += token;
        continue;
      }
      let next = token;
      if (line) {
        result.push(line);
        line = "";
        next = next.replace(/^[ \t]+/, "");
      }
      // Split only a word that cannot fit on an empty line.
      for (const character of next) {
        if (line && !fits(line + character)) {
          result.push(line);
          line = "";
        }
        line += character;
      }
    }
    result.push(line);
  }
  return result;
}
