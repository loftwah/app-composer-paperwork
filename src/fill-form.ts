import type { FieldValue, Snapshot } from "./document.ts";

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

// Controls are freshly constructed from a page of widgets. Keep radio
// buttons in a separate form so editing the draft never affects the canvas.
export function fillForm(layer: DocumentFragment, form: HTMLFormElement, values: Snapshot["values"],
  changes: Map<string, FieldValue>, changed: () => void) {
  const groups = new Map<string, {id: number; options: Set<string>}>();
  form.replaceChildren();
  for (const source of layer.querySelectorAll<Control>("[data-field]:enabled")) {
    const name = source.dataset.field!;
    if (!name || !Object.hasOwn(values, name)) continue;
    const radio = source.type === "radio";
    const group = groups.get(name) ?? { id: groups.size, options: new Set<string>() };
    const options = group.options;
    if (options.has(radio ? source.value : "")) continue;
    options.add(radio ? source.value : "");
    groups.set(name, group);

    const label = source.getAttribute("aria-label") || name;
    const input = source;
    input.dataset.draft = name;
    input.removeAttribute("style");
    input.removeAttribute("data-field");
    input.removeAttribute("aria-label");
    // A separate form owner keeps radio choices independent from the PDF.
    if (radio) input.name = "option-" + group.id;
    const row = document.createElement("label");
    row.textContent = label[0].toUpperCase() + label.slice(1) + (source.required ? " (required)" : "");
    if (radio || input.type === "checkbox") {
      row.className = "fill-choice";
      row.prepend(input);
    } else row.append(input);
    form.append(row);
    input.oninput = () => {
      const value = input instanceof HTMLSelectElement
        ? Array.from(input.selectedOptions, option => option.value)
        : input instanceof HTMLInputElement && input.type === "checkbox"
          ? input.checked
          : input.value;
      if (JSON.stringify(values[name]) === JSON.stringify(value)) changes.delete(name);
      else changes.set(name, value);
      changed();
    };
  }
}
