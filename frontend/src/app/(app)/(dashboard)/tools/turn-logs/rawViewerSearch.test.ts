import assert from "node:assert/strict";
import test from "node:test";
import { findMatches, matchAncestorPaths, pathKey } from "./rawViewerSearch";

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

test("matchAncestorPaths opens every container on the way to a key or value match", () => {
  const open = matchAncestorPaths({ a: { b: [{ c: "Needle here" }] }, other: { x: 1 } }, "needle");
  assert.deepEqual([...open].sort(), [pathKey([]), pathKey(["a"]), pathKey(["a", "b"]), pathKey(["a", "b", 0])].sort());
  assert.ok(matchAncestorPaths({ deep: { needleKey: 1 } }, "NEEDLE").has(pathKey(["deep"])));
  assert.equal(matchAncestorPaths({ a: 1 }, "").size, 0);
});
