import assert from "node:assert/strict";
import test from "node:test";

import { parseNumberInput } from "./numberInput";

test("a cleared number input is no value, not 0", () => {
  assert.equal(parseNumberInput(""), undefined);
  assert.equal(parseNumberInput("  "), undefined);
});

test("numbers parse, including an explicit 0", () => {
  assert.equal(parseNumberInput("0"), 0);
  assert.equal(parseNumberInput("42"), 42);
  assert.equal(parseNumberInput("1.5"), 1.5);
});
