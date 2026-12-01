import assert from "node:assert/strict";
import test from "node:test";
import { taskHomeLabel } from "./taskHomeLabels";

test("home labels describe changes without legacy bodies or arbitrary metadata", () => {
  const secret = "Retained full task body";
  const label = taskHomeLabel("task.updated", { changes: [
    { field: "description", from: secret, to: secret },
    { field: "outcome", to: secret },
    { field: "priority", from: "LOW", to: "HIGH" },
    { field: secret, to: secret },
    { field: "dependsOn", added: ["TASK-42", secret], removed: ["TASK-7"] },
  ], body: secret });
  assert.equal(label, "Description edited, What changed edited, Priority Low → High, depends on TASK-42; no longer on TASK-7");
  assert.doesNotMatch(label, /Retained/);
  assert.equal(taskHomeLabel("step.status_changed", { to: "COMPLETED", title: secret }), "Step completed");
  assert.equal(taskHomeLabel("step.updated", { fields: ["output", secret] }), "Step output edited");
});

test("malformed metadata is safe and labels remain bounded", () => {
  for (const meta of [null, [], "bad", { changes: [null, 1, {}] }]) {
    assert.equal(taskHomeLabel("task.updated", meta), "Edited");
  }
  assert.equal(taskHomeLabel("task.status_changed", { from: {}, to: [] }), "? → ?");
  assert.equal(taskHomeLabel("task.focus_changed", { to: 0 }), "Focus moved");
  assert.equal(taskHomeLabel("task.focus_changed", { to: null }), "Left focus");
  assert.ok(taskHomeLabel("task.updated", { changes: Array.from({ length: 50 }, () => ({
    field: "priority", from: "a".repeat(1000), to: "b".repeat(1000),
  })) }).length <= 360);
});
