import assert from "node:assert/strict";
import { test } from "node:test";
import { parseColorInput } from "./parseColorInput";

test("hex forms normalize to lowercase #rrggbb", () => {
  assert.equal(parseColorInput("#6C5E5A"), "#6c5e5a");
  assert.equal(parseColorInput("6c5e5a"), "#6c5e5a");
  assert.equal(parseColorInput(" #abc "), "#aabbcc");
});

test("rgb triplets in common spellings", () => {
  assert.equal(parseColorInput("108, 94, 90"), "#6c5e5a");
  assert.equal(parseColorInput("108 94 90"), "#6c5e5a");
  assert.equal(parseColorInput("rgb(108,94,90)"), "#6c5e5a");
  assert.equal(parseColorInput("RGB( 0, 0, 255 )"), "#0000ff");
});

test("rejects partial or out-of-range input", () => {
  for (const bad of ["", "#6c5e5", "108, 94", "256, 0, 0", "rgb(1,2,3", "zzzzzz", "1,2,3,4"]) {
    assert.equal(parseColorInput(bad), null, bad);
  }
});
