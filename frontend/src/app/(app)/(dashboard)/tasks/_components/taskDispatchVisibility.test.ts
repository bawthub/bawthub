import assert from "node:assert/strict";
import test from "node:test";
import { dispatchStartsCollapsed } from "./taskDispatchVisibility";

test("completed, cancelled and archived tasks hide dispatch behind Run again", () => {
  assert.equal(dispatchStartsCollapsed({ status: "COMPLETED", archivedAt: null }), true);
  assert.equal(dispatchStartsCollapsed({ status: "CANCELLED", archivedAt: null }), true);
  assert.equal(dispatchStartsCollapsed({ status: "COMPLETED", archivedAt: "2026-10-01T00:00:00Z" }), true);
});

test("open and failed tasks keep dispatch expanded", () => {
  for (const status of ["QUEUED", "PLANNING", "REFINED", "IN_PROGRESS", "REVIEW", "BLOCKED", "BUG", "FAILED"] as const) {
    assert.equal(dispatchStartsCollapsed({ status, archivedAt: null }), false, status);
  }
  assert.equal(dispatchStartsCollapsed({ status: "QUEUED" }), false);
});
