import { strict as assert } from "node:assert";
import { test } from "node:test";
import { visibleApprovalFeedItems } from "./visibleFeed";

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
