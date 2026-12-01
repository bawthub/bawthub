import assert from "node:assert/strict";
import { test } from "node:test";
import { createReorderReconciler } from "./reorderReconciler";

const order = (...ids: string[]) => ids;

test("a successful reorder settles with nothing to restore", () => {
  const r = createReorderReconciler<string[]>();
  const before = order("a", "b", "c");
  r.begin(before, order("b", "c", "a"));
  assert.deepEqual(r.settle(true), { restore: null });
});

test("a single failed reorder restores the exact pre-drag order", () => {
  const r = createReorderReconciler<string[]>();
  const before = order("a", "b", "c");
  const after = order("b", "c", "a");
  r.begin(before, after);
  const done = r.settle(false);
  assert.equal(done?.restore?.(after), before);
});

test("two overlapping failed drags return to the order before the first", () => {
  const r = createReorderReconciler<string[]>();
  const persisted = order("a", "b", "c");
  const first = order("b", "c", "a");
  const second = order("c", "a", "b");
  r.begin(persisted, first);
  r.begin(first, second);
  assert.equal(r.settle(false), null, "waits while the second is outstanding");
  const done = r.settle(false);
  assert.equal(done?.restore?.(second), persisted);
});

test("an earlier failure never undoes a later drag while it is outstanding", () => {
  const r = createReorderReconciler<string[]>();
  const persisted = order("a", "b", "c");
  const first = order("b", "c", "a");
  r.begin(persisted, first);
  r.begin(first, order("c", "a", "b"));
  assert.equal(r.settle(false), null);
});

test("a refreshed order is kept even when the reorders failed", () => {
  const r = createReorderReconciler<string[]>();
  const persisted = order("a", "b", "c");
  r.begin(persisted, order("b", "c", "a"));
  const refreshed = order("c", "b", "a");
  const done = r.settle(false);
  assert.equal(done?.restore?.(refreshed), refreshed);
});

test("state resets after a settled batch", () => {
  const r = createReorderReconciler<string[]>();
  r.begin(order("a"), order("b"));
  r.settle(false);
  const before = order("x", "y");
  r.begin(before, order("y", "x"));
  assert.deepEqual(r.settle(true), { restore: null });
});
