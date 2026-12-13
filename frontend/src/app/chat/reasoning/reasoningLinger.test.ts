import assert from "node:assert/strict";
import test from "node:test";
import { lingerMs } from "./ReasoningPane";

test("lingerMs keeps a short thought open at least 10 s (TASK-3125)", () => {
  assert.equal(lingerMs("Checking the file."), 10_000);
});

test("lingerMs scales about 1 s per 15 words above the floor", () => {
  assert.equal(lingerMs(Array(180).fill("word").join(" ")), 12_000);
});

test("lingerMs caps at 15 s", () => {
  assert.equal(lingerMs(Array(1000).fill("word").join(" ")), 15_000);
});
