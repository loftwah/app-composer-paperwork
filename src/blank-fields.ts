import type { Snapshot, Widget } from "./document.ts";

// PDF fields can have several widgets (including one per radio option).
// Only PDF-required boxes need a tick. Optional boxes can stay unchecked.
export function isAnswered(value: Snapshot["values"][string]) {
  if (Array.isArray(value)) return value.some((v) => v.trim());
  return typeof value === "string" ? !!value.trim() : value;
}

export function blankFields(
  pages: Widget[][],
  values: Snapshot["values"],
  page: number,
  after: string,
) {
  const seen = new Set<string>();
  const blanks: { page: number; name: string }[] = [];
  let start = 0;
  for (let offset = 0; offset < pages.length; offset++) {
    const index = (page + offset) % pages.length;
    for (const widget of pages[index]) {
      const name = widget.fieldName;
      if (
        !name ||
        widget.readOnly ||
        (widget.checkBox && !widget.required) ||
        seen.has(name) ||
        !Object.hasOwn(values, name)
      )
        continue;
      seen.add(name);
      if (!isAnswered(values[name]))
        blanks.push({ page: index, name });
      if (index === page && name === after) start = blanks.length;
    }
  }
  return {
    available: seen.size > 0,
    count: blanks.length,
    next: blanks[start] ?? blanks[0],
  };
}

// Keep native values in the form. Review needs only the field label and status.
export function reviewFields(pages: Widget[][], values: Snapshot["values"]) {
  const seen = new Set<string>();
  return pages.flatMap((widgets, page) =>
    widgets.flatMap((widget) => {
      const name = widget.fieldName;
      if (
        !name ||
        seen.has(name) ||
        widget.readOnly ||
        !Object.hasOwn(values, name)
      )
        return [];
      seen.add(name);
      const answered = isAnswered(values[name]);
      const status = widget.checkBox
        ? answered
          ? "Checked"
          : "Unchecked"
        : answered
          ? "Filled"
          : "Blank";
      return [
        {
          page,
          name,
          label: widget.alternativeText?.trim(),
          required: !!widget.required,
          missing: !!widget.required && !answered,
          status,
        },
      ];
    }),
  );
}

export function openingHint(pageCount: number, fields: number) {
  const pages = pageCount === 1 ? "1 page" : `${pageCount} pages`;
  if (!fields)
    return `${pages} ready. No editable fields. Choose Text to type on the page.`;
  return `${pages} ready. ${fields} editable ${fields === 1 ? "field" : "fields"}. Select a field to fill it in.`;
}
