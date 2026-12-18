import assert from "node:assert/strict";
import test from "node:test";
import { findMatches } from "./rawViewerSearch";

test("findMatches returns case-insensitive, non-overlapping offsets", () => {
  assert.deepEqual(findMatches("Abc abc ABC", "abc"), [0, 4, 8]);
  assert.deepEqual(findMatches("aaaa", "aa"), [0, 2]);
});

test("findMatches returns nothing for an empty query or no match", () => {
  assert.deepEqual(findMatches("abc", ""), []);
  assert.deepEqual(findMatches("abc", "z"), []);
});

test("findMatches caps the match count", () => {
  assert.equal(findMatches("x".repeat(100), "x", 10).length, 10);
});
