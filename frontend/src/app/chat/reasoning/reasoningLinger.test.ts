import assert from "node:assert/strict";
import test from "node:test";
import { lingerMs } from "./ReasoningPane";

test("lingerMs keeps a short thought open at least 4 s (TASK-3125)", () => {
  assert.equal(lingerMs("Checking the file."), 4_000);
});

test("lingerMs scales about 1 s per 15 words", () => {
  assert.equal(lingerMs(Array(120).fill("word").join(" ")), 8_000);
});

test("lingerMs caps at 12 s", () => {
  assert.equal(lingerMs(Array(1000).fill("word").join(" ")), 12_000);
});
