import assert from "node:assert/strict";
import test from "node:test";
import { archiveChipState } from "./archiveChipState";
import { focusChipState } from "./focusChipState";

const at = "2026-10-24T00:00:00.000Z";

test("a finished task gets Archive, or Unarchive once archived", () => {
  for (const status of ["COMPLETED", "FAILED", "CANCELLED"]) {
    assert.deepEqual(archiveChipState(status, null, true), { kind: "toggle", to: true }, status);
    assert.deepEqual(archiveChipState(status, at, true), { kind: "toggle", to: false }, status);
  }
});

test("a read-only view shows only the Archived label", () => {
  assert.deepEqual(archiveChipState("COMPLETED", at, false), { kind: "archived" });
  assert.deepEqual(archiveChipState("COMPLETED", null, false), { kind: "none" });
});

test("open and deleted work has no archive control", () => {
  for (const status of ["QUEUED", "PLANNING", "REFINED", "IN_PROGRESS", "REVIEW", "BUG", "BLOCKED", "DELETED"]) {
    assert.deepEqual(archiveChipState(status, null, true), { kind: "none" }, status);
  }
});

test("the archive control and the focus chip never show together", () => {
  for (const status of ["QUEUED", "IN_PROGRESS", "REVIEW", "BLOCKED", "COMPLETED", "FAILED", "CANCELLED", "DELETED"]) {
    for (const editable of [true, false]) {
      const focus = focusChipState(status, editable ? null : 1, editable).kind !== "none";
      const archive = archiveChipState(status, editable ? null : at, editable).kind !== "none";
      assert.ok(!(focus && archive), `${status} ${editable}`);
    }
  }
});
