import { strict as assert } from "node:assert";
import { test } from "node:test";
import { isOpsJobEntry, opsJobEntryLink, opsJobFinished } from "./opsJobEntry";

test("TASK-1183: an ops job entry opens its job page", () => {
  const meta = { type: "ops_job", jobId: "abc-123", phase: "finished", state: "lost" };
  assert.equal(isOpsJobEntry(meta), true);
  assert.equal(opsJobEntryLink(meta), "/ops/approvals?tab=operations&job=abc-123");
  assert.equal(opsJobFinished(meta), true);
  assert.equal(opsJobFinished({ ...meta, phase: "started" }), false);
});

test("TASK-1183: other entries and unusable job ids get no job link", () => {
  assert.equal(opsJobEntryLink({ type: "push", jobId: "abc" }), null);
  assert.equal(opsJobEntryLink({ type: "ops_job", jobId: "../x?y" }), null);
  assert.equal(opsJobEntryLink({ type: "ops_job" }), null);
  assert.equal(opsJobEntryLink(null), null);
});
