import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_MINIMUM_TEXT_SIZE, MINIMUM_TEXT_SIZE_KEY, MINIMUM_TEXT_SIZE_OPTIONS, normalizeMinimumTextSize } from "./minimumTextSize";

test("minimum text size uses one server preference key with a readable default", () => {
  assert.equal(MINIMUM_TEXT_SIZE_KEY, "minimum-text-size");
  assert.equal(DEFAULT_MINIMUM_TEXT_SIZE, 12);
  assert.deepEqual(MINIMUM_TEXT_SIZE_OPTIONS, [11, 12, 13, 14, 15, 16]);
});

test("all six saved minimums, including11 and existing12–16, normalize unchanged", () => {
  for (const value of MINIMUM_TEXT_SIZE_OPTIONS) assert.equal(normalizeMinimumTextSize(value), value);
});

test("invalid or legacy preference values cannot inject CSS or bypass the floor", () => {
  for (const value of [undefined, null, true, "16", "8px", "16px; color:red", 0, 8, 10, 10.9, 11.5, 13.5, 17, NaN, Infinity, {}, []]) {
    assert.equal(normalizeMinimumTextSize(value), 12);
  }
});
