import type { FieldValue, Snapshot } from "./document.ts";

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

// Copy only the editor's native controls, never markup from the PDF. Keep
// changes separate until Apply, including unselected radio groups and lists.
export function fillForm(layer: HTMLElement, form: HTMLFormElement, values: Snapshot["values"]) {
  const changes = new Map<string, FieldValue>();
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

    const input = source.cloneNode(true) as Control;
    input.removeAttribute("style");
    input.removeAttribute("data-field");
    input.removeAttribute("aria-label");
    // A separate form owner keeps radio choices independent from the PDF.
    if (radio) input.name = "option-" + group.id;
    if (input instanceof HTMLSelectElement && source instanceof HTMLSelectElement) {
      input.size = Math.min(source.size, 5);
      for (const option of input.options)
        option.selected = source.options[option.index].selected;
    }
    const row = document.createElement("label");
    const label = source.getAttribute("aria-label") || name;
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
    };
  }
  return changes;
}
