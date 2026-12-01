import assert from "node:assert/strict";
import test from "node:test";
import { mergeReorder } from "./taskReorder";

test("a filtered reorder keeps hidden tasks in their slots", () => {
  // Full order a b c d e; filter hides b and d; user drags e above a.
  assert.deepEqual(mergeReorder(["a", "b", "c", "d", "e"], ["e", "a", "c"]), ["e", "b", "a", "d", "c"]);
});

test("an unfiltered reorder is written as given", () => {
  assert.deepEqual(mergeReorder(["a", "b", "c"], ["c", "a", "b"]), ["c", "a", "b"]);
});
