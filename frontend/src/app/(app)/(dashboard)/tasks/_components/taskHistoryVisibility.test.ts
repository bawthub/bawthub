import assert from "node:assert/strict";
import test from "node:test";
import { TASK_STATUSES, TASK_STATUS_INFO } from "@/lib/taskStatuses";
import { taskHistoryStartsCollapsed } from "./taskHistoryVisibility";

test("only closed or archived tasks start with folded history", () => {
  for (const status of TASK_STATUSES) {
    assert.equal(taskHistoryStartsCollapsed({ status, archivedAt: null }), TASK_STATUS_INFO[status].group === "closed", status);
    assert.equal(taskHistoryStartsCollapsed({ status, archivedAt: "2026-11-11T00:00:00Z" }), true, `archived ${status}`);
  }
});
