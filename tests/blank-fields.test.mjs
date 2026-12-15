import { test } from "node:test";
import assert from "node:assert/strict";
import { blankFields } from "../src/blank-fields.ts";

const pages = [
  [
    { fieldName: "id", readOnly: true },
    { fieldName: "name" },
    { fieldName: "name" },
    { fieldName: "permission", checkBox: true },
    { fieldName: "day" },
    { fieldName: "unmapped" },
  ],
  [
    { fieldName: "shift", radioButton: true },
    { fieldName: "shift", radioButton: true },
    { fieldName: "time" },
  ],
];
const values = {
  id: "",
  name: "  ",
  permission: false,
  day: [],
  shift: "",
  time: ["Evening"],
};
test("skip a locked ID, checkbox, known answers and duplicate widgets", () => {
  assert.deepEqual(blankFields(pages, values, 0, ""), {
    available: true,
    count: 3,
    next: { name: "name", page: 0 },
  });
  assert.equal(blankFields(pages, values, 0, "name").next.name, "day");
  assert.equal(blankFields(pages, values, 0, "day").next.name, "shift");
  assert.equal(blankFields(pages, values, 1, "shift").next.name, "name");
  assert.equal(
    blankFields(pages, { ...values, shift: "Morning" }, 1, "").next.name,
    "name",
  );
});
test("wrap to the only empty field and leave optional choices untouched", () => {
  const answered = {
    ...values,
    name: "Jordan",
    day: ["Monday"],
    shift: "Morning",
  };
  assert.deepEqual(blankFields(pages, answered, 0, "name"), {
    available: true,
    count: 0,
    next: undefined,
  });
  assert.equal(
    blankFields(pages, { ...answered, day: [""] }, 0, "day").next.name,
    "day",
  );
  assert.equal(blankFields([[]], {}, 0, "").available, false);
  assert.equal(
    blankFields([[{ fieldName: "permission", checkBox: true }]], values, 0, "")
      .available,
    false,
  );
});
