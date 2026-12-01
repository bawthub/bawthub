import assert from "node:assert/strict";
import test from "node:test";
import { textMatchState } from "./useTasksGrid";

const hits = new Set(["a"]);

test("short queries don't use the full-text lookup", () => {
  assert.deepEqual(textMatchState("x", "x", undefined, false), { matches: undefined, state: "off" });
});

test("matches belong only to the exact current query (TASK-1346)", () => {
  // Typed "beta" while the debounced lookup is still "alpha": alpha's hits must not count.
  assert.deepEqual(textMatchState("beta", "alpha", hits, false), { matches: undefined, state: "pending" });
  assert.deepEqual(textMatchState("beta", "beta", undefined, false), { matches: undefined, state: "pending" });
  assert.deepEqual(textMatchState("beta", "beta", hits, false), { matches: hits, state: "ready" });
});

test("a failed lookup reports error instead of looking complete", () => {
  assert.deepEqual(textMatchState("beta", "beta", undefined, true), { matches: undefined, state: "error" });
});

test("a failed refresh of a cached search still reports error, keeping the last matches", () => {
  assert.deepEqual(textMatchState("beta", "beta", hits, true), { matches: hits, state: "error" });
});
