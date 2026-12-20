import { test } from "node:test";
import assert from "node:assert/strict";
import { blankFields, reviewFields } from "../src/blank-fields.ts";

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

test("review groups shared fields once, distinguishes required checkboxes and keeps answers private", () => {
  const form = [
    [
      { fieldName: "id", readOnly: true },
      { fieldName: "permission", checkBox: true, required: true },
      { fieldName: "update", checkBox: true },
      { fieldName: "choice", required: true, radioButton: true },
      { fieldName: "choice", required: true, radioButton: true },
      { fieldName: "day", required: true },
    ],
    [
      { fieldName: "day" },
      { fieldName: "name", required: true, alternativeText: " Your name " },
    ],
  ];
  const current = {
    id: "secret",
    permission: false,
    update: false,
    choice: "",
    day: ["  "],
    name: "Private",
  };
  const review = reviewFields(form, current);
  assert.deepEqual(
    review.map(({ status, missing }) => [status, missing]),
    [
      ["Unchecked", true],
      ["Unchecked", false],
      ["Blank", true],
      ["Blank", true],
      ["Filled", false],
    ],
  );
  assert.equal(review.at(-1).page, 1);
  assert.equal(review.at(-1).label, "Your name");
  assert.doesNotMatch(JSON.stringify(review), /secret|Private/);
  const done = reviewFields(form, {
    ...current,
    choice: "yes",
    permission: true,
    day: ["Saturday"],
  });
  assert.equal(
    done.some((field) => field.missing),
    false,
  );
  assert.equal(done[0].status, "Checked");
});

import { openingHint } from "../src/blank-fields.ts";

test("flat pages explain the Text tool and forms count editable fields", () => {
  assert.match(openingHint(1, 0), /^1 page ready\. No editable fields\. Choose Text/);
  assert.match(openingHint(1, 1), /1 editable field\./);
  assert.match(openingHint(2, 3), /^2 pages ready\. 3 editable fields\./);
});

test("next blank visits only editable required unchecked boxes, once per field", () => {
  const consent = { fieldName: "consent", checkBox: true, required: true };
  const form = [
    [{ ...consent, fieldName: "optional", required: false }],
    [consent, { ...consent, fieldName: "locked", readOnly: true }],
    [consent],
  ];
  const current = { optional: false, consent: false, locked: false };
  assert.deepEqual(blankFields(form, current, 0, ""), {
    available: true,
    count: 1,
    next: { page: 1, name: "consent" },
  });
  assert.equal(blankFields(form, { ...current, consent: true }, 1, "consent").count, 0);
});
