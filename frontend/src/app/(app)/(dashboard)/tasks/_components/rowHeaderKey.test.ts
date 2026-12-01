import assert from "node:assert/strict";
import test from "node:test";
import { rowHeaderToggles } from "./rowHeaderKey";

const header = {};
const childSelect = {};

test("Enter or Space on the header itself toggles the row", () => {
  assert.equal(rowHeaderToggles({ key: "Enter", target: header, currentTarget: header }), true);
  assert.equal(rowHeaderToggles({ key: " ", target: header, currentTarget: header }), true);
  assert.equal(rowHeaderToggles({ key: "a", target: header, currentTarget: header }), false);
});

test("Enter or Space bubbling from a child Select or combobox does not toggle", () => {
  assert.equal(rowHeaderToggles({ key: "Enter", target: childSelect, currentTarget: header }), false);
  assert.equal(rowHeaderToggles({ key: " ", target: childSelect, currentTarget: header }), false);
});
