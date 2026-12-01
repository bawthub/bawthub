import assert from "node:assert/strict";
import test from "node:test";
import { clearsFocus, parseFocusInput, placeFocused } from "./taskFocus";

test("clearsFocus is true for exactly the finished statuses", () => {
  for (const status of ["COMPLETED", "FAILED", "CANCELLED", "DELETED"]) assert.equal(clearsFocus(status), true);
  for (const status of ["QUEUED", "PLANNING", "REFINED", "IN_PROGRESS", "REVIEW", "BUG", "BLOCKED", "completed", undefined, null]) {
    assert.equal(clearsFocus(status), false, String(status));
  }
});

test("parseFocusInput accepts the documented shapes and trims the anchor", () => {
  assert.deepEqual(parseFocusInput({ on: false }), { ok: true, value: { on: false } });
  assert.deepEqual(parseFocusInput({ on: true }), { ok: true, value: { on: true } });
  for (const placement of ["top", "bottom"]) {
    assert.deepEqual(parseFocusInput({ on: true, placement }), { ok: true, value: { on: true, placement } });
  }
  for (const placement of ["before", "after"]) {
    assert.deepEqual(parseFocusInput({ on: true, placement, anchorId: " TASK-7 " }), {
      ok: true, value: { on: true, placement, anchorId: "TASK-7" },
    });
  }
});

test("parseFocusInput rejects every malformed shape with a reason", () => {
  const cases: Array<[unknown, RegExp]> = [
    [undefined, /must be an object/],
    [null, /must be an object/],
    [true, /must be an object/],
    [[], /must be an object/],
    [{}, /focus.on must be true or false/],
    [{ on: "true" }, /focus.on must be true or false/],
    [{ on: true, rank: 1 }, /unknown fields: rank/],
    [{ on: false, placement: "top" }, /only when focus.on is true/],
    [{ on: false, anchorId: "x" }, /only when focus.on is true/],
    [{ on: true, placement: "middle" }, /placement must be one of top, bottom, before, after/],
    [{ on: true, placement: "before" }, /"before" needs focus.anchorId/],
    [{ on: true, placement: "after" }, /"after" needs focus.anchorId/],
    [{ on: true, anchorId: "x" }, /anchorId needs focus.placement/],
    [{ on: true, placement: "top", anchorId: "x" }, /anchorId needs focus.placement/],
    [{ on: true, placement: "after", anchorId: "  " }, /anchorId must be a task id/],
    [{ on: true, placement: "after", anchorId: 7 }, /anchorId must be a task id/],
  ];
  for (const [input, error] of cases) {
    const result = parseFocusInput(input);
    assert.equal(result.ok, false, JSON.stringify(input));
    assert.match((result as { error: string }).error, error);
  }
});

test("placeFocused: on without placement appends a newcomer and keeps a focused task in place", () => {
  assert.deepEqual(placeFocused(["a", "b"], "c", { on: true }), ["a", "b", "c"]);
  assert.deepEqual(placeFocused(["a", "b", "c"], "a", { on: true }), ["a", "b", "c"]);
  assert.deepEqual(placeFocused([], "a", { on: true }), ["a"]);
});

test("placeFocused: top, bottom, before and after, from inside or outside the order", () => {
  const order = ["a", "b", "c", "d"];
  assert.deepEqual(placeFocused(order, "c", { on: true, placement: "top" }), ["c", "a", "b", "d"]);
  assert.deepEqual(placeFocused(order, "b", { on: true, placement: "bottom" }), ["a", "c", "d", "b"]);
  assert.deepEqual(placeFocused(order, "x", { on: true, placement: "top" }), ["x", "a", "b", "c", "d"]);
  assert.deepEqual(placeFocused(order, "d", { on: true, placement: "before", anchorId: "b" }), ["a", "d", "b", "c"]);
  assert.deepEqual(placeFocused(order, "a", { on: true, placement: "after", anchorId: "c" }), ["b", "c", "a", "d"]);
  assert.deepEqual(placeFocused(order, "x", { on: true, placement: "after", anchorId: "d" }), ["a", "b", "c", "d", "x"]);
  assert.deepEqual(placeFocused(order, "a", { on: true, placement: "before", anchorId: "b" }), order);
});

test("placeFocused: unfocus removes the task and keeps everyone else's order", () => {
  assert.deepEqual(placeFocused(["a", "b", "c"], "b", { on: false }), ["a", "c"]);
  assert.deepEqual(placeFocused(["a", "b"], "x", { on: false }), ["a", "b"]);
});

test("placeFocused: an anchor outside the order is null (the server answers 409)", () => {
  assert.equal(placeFocused(["a", "b"], "c", { on: true, placement: "before", anchorId: "z" }), null);
  // The task itself is never its own anchor once removed from the order.
  assert.equal(placeFocused(["a", "b"], "a", { on: true, placement: "after", anchorId: "a" }), null);
});

test("placeFocused never mutates its input", () => {
  const order = Object.freeze(["a", "b", "c"]);
  placeFocused(order, "c", { on: true, placement: "top" });
  placeFocused(order, "a", { on: false });
  assert.deepEqual(order, ["a", "b", "c"]);
});
