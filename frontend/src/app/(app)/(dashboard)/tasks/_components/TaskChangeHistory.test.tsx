import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import TaskChangeHistory, { TaskChangeRows } from "./TaskChangeHistory";
import { describeTaskEvent } from "@/lib/taskChangeLabels";
import type { AgentActivity } from "@/app/tasks/api";
import { TASK_STATUS_INFO } from "@/lib/taskStatuses";

const ev = (type: string, meta: Record<string, unknown> | null, extra: Partial<AgentActivity> = {}): AgentActivity => ({
  id: `a-${type}`, type, actorType: "bot", actorId: "nova", taskId: "t", projectId: null, meta, createdAt: "2026-11-11T06:00:00.000Z", ...extra,
});

test("the history starts folded and fetches nothing until opened", () => {
  const html = renderToStaticMarkup(<TaskChangeHistory taskId="t1" />);
  assert.match(html, /Change history/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /hidden=""/);
  assert.doesNotMatch(html, /Loading history/);
});

test("events read as one plain line each", () => {
  assert.equal(
    describeTaskEvent(ev("task.status_changed", { from: "QUEUED", to: "BLOCKED" })),
    `${TASK_STATUS_INFO.QUEUED.label} → ${TASK_STATUS_INFO.BLOCKED.label}`,
  );
  assert.equal(describeTaskEvent(ev("task.assigned", { botId: "vex" })), "Assigned to vex");
  assert.equal(
    describeTaskEvent(ev("task.updated", { changes: [
      { field: "priority", from: "MEDIUM", to: "HIGH" }, { field: "description" }, { field: "outcome", cleared: true },
      { field: "dependsOn", added: ["TASK-9"], removed: [] }, { field: "imageUrls", added: 1, removed: 0 },
    ] })),
    "Priority Medium → High, Description edited, What changed cleared, depends on TASK-9, 1 image added",
  );
  assert.equal(describeTaskEvent(ev("task.updated", {})), "Edited", "older events without details still read");
  assert.equal(describeTaskEvent(ev("task.review_added", { verdict: "APPROVE" })), "Review: Approve");
});

test("rows wrap long lines instead of overflowing a phone", () => {
  const html = renderToStaticMarkup(<TaskChangeRows activities={[ev("task.created", null)]} />);
  assert.match(html, /Created/);
  assert.match(html, /overflow-wrap:anywhere/);
  assert.match(html, /nova/);
});

test("TASK-2342: batch step.status_changed gets a count label; single-step label unchanged", () => {
  const ev = (meta: Record<string, unknown>) => describeTaskEvent({ type: "step.status_changed", meta } as AgentActivity);
  assert.equal(ev({ batch: true, count: 3, stepIds: ["a", "b", "c"] }), "3 steps updated");
  assert.equal(ev({ batch: true, count: 1, stepIds: ["a"] }), "1 step updated");
  assert.equal(ev({ batch: true }), "Steps updated");
  assert.equal(ev({ title: "Write tests", from: "PENDING", to: "COMPLETED" }),
    `Step “Write tests” ${TASK_STATUS_INFO.COMPLETED.label.toLowerCase()}`);
});
