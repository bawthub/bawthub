import assert from "node:assert/strict";
import test from "node:test";
import { calculateChangedFilesDockWidth } from "./dockWidth";

test("starts compact from the collapsed summary", () => {
  assert.equal(calculateChangedFilesDockWidth(1000, 180, null), 280);
});

test("grows to fit the longest visible file row when expanded", () => {
  assert.equal(calculateChangedFilesDockWidth(1000, 180, 650), 760);
});

test("shrinks back to the summary width when collapsed", () => {
  assert.equal(calculateChangedFilesDockWidth(1000, 180, 650), 760);
  assert.equal(calculateChangedFilesDockWidth(1000, 180, null), 280);
});

test("caps long filenames to the available chat width", () => {
  assert.equal(calculateChangedFilesDockWidth(1000, 180, 2000), 1000);
});
