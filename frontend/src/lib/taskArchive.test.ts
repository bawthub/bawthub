import assert from "node:assert/strict";
import test from "node:test";
import { ARCHIVABLE_STATUSES, archiveStatusError, isArchivable, isArchived, parseArchivedInput } from "./taskArchive";
import { FOCUS_CLEARING_STATUSES } from "./taskFocus";

test("only the finished statuses that stay on the board can be archived", () => {
  assert.deepEqual([...ARCHIVABLE_STATUSES], ["COMPLETED", "FAILED", "CANCELLED"]);
  for (const status of ARCHIVABLE_STATUSES) assert.equal(isArchivable(status), true);
  for (const status of ["QUEUED", "PLANNING", "REFINED", "IN_PROGRESS", "REVIEW", "BUG", "BLOCKED", "DELETED", "completed", undefined, null]) {
    assert.equal(isArchivable(status), false, String(status));
  }
  // Every archivable status also clears focus: an archived task is never focused.
  for (const status of ARCHIVABLE_STATUSES) assert.ok((FOCUS_CLEARING_STATUSES as readonly string[]).includes(status));
});

test("isArchived reads archivedAt", () => {
  assert.equal(isArchived({ archivedAt: "2026-10-24T00:00:00.000Z" }), true);
  assert.equal(isArchived({ archivedAt: new Date() }), true);
  assert.equal(isArchived({ archivedAt: null }), false);
  assert.equal(isArchived({}), false);
});

test("parseArchivedInput accepts only a boolean", () => {
  assert.deepEqual(parseArchivedInput(true), { ok: true, value: true });
  assert.deepEqual(parseArchivedInput(false), { ok: true, value: false });
  for (const value of ["true", 1, 0, null, undefined, {}]) {
    assert.deepEqual(parseArchivedInput(value), { ok: false, error: "archived must be true or false" }, String(value));
  }
});

test("archiveStatusError names the status that cannot be archived", () => {
  for (const status of ARCHIVABLE_STATUSES) assert.equal(archiveStatusError(status), null);
  assert.equal(archiveStatusError("REVIEW"), "Only COMPLETED, FAILED, CANCELLED tasks can be archived (status is REVIEW)");
});
