import { strict as assert } from "node:assert";
import { test } from "node:test";
import { visibleApprovalFeedItems, visibleOpsJobFeedItems } from "./visibleFeed";

const items = [
  { id: "pending", metadata: { type: "approval", requestId: "request-1" } },
  { id: "resolved", metadata: { type: "approval", requestId: "request-2" } },
  { id: "task", metadata: { type: "agent_task", requestId: "request-1" } },
  { id: "legacy", metadata: { type: "approval" } },
];

test("only feed rows for still-pending approval IDs are hidden", () => {
  assert.deepEqual(visibleApprovalFeedItems(items, new Set(["request-1"])).map((item) => item.id), [
    "resolved", "task", "legacy",
  ]);
  assert.deepEqual(visibleApprovalFeedItems(items, new Set()).map((item) => item.id), [
    "pending", "resolved", "task", "legacy",
  ]);
});

test("an ops job has one row: its newest, or none when the job list shows it", () => {
  const feed = [
    { id: "a-done", metadata: { type: "ops_job", jobId: "a" } },
    { id: "b-done", metadata: { type: "ops_job", jobId: "b" } },
    { id: "a-started", metadata: { type: "ops_job", jobId: "a" } },
    { id: "old", metadata: { type: "ops_job" } },
    { id: "task", metadata: { type: "agent_task", jobId: "a" } },
  ];
  assert.deepEqual(visibleOpsJobFeedItems(feed, new Set(["b"])).map((i) => i.id), ["a-done", "old", "task"]);
});
