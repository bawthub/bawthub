import assert from "node:assert/strict";
import test from "node:test";
import { approvalHistoryEntry, loadApprovalHistory, type ApprovalHistoryRow, type ApprovalNotice } from "./approvalHistory";
import { visibleApprovalFeedItems } from "./visibleFeed";

const item: ApprovalNotice = {
  botId: "worker",
  title: "Approval needed: OPS_RUN",
  body: "Restart the app",
  metadata: { type: "approval", requestId: "request-1" },
};
const row: ApprovalHistoryRow = {
  id: "request-1", bot_id: "worker", status: "approved", tool_name: "mcp__service__ops_run",
  tool_arguments: { operation: "service.restart-app", args: { task_id: "TASK-123", target: "dev" } },
  resolved_by_bot: "reviewer",
};

test("canonical decisions are distinct from operation execution and retain scoped context", () => {
  const entry = approvalHistoryEntry(item, [row]);
  assert.equal(entry.status, "Approved");
  assert.equal(entry.resolved, true);
  assert.equal(entry.pending, false);
  assert.equal(entry.resolver, "reviewer");
  assert.equal(entry.context, "restart-app · TASK-123 · target=dev");
  assert.doesNotMatch(entry.status, /succeeded|completed/i);
  for (const [status, label] of Object.entries({
    denied: "Denied", cancelled: "Cancelled", responded: "Responded", expired: "Expired", superseded: "Superseded",
  })) {
    assert.equal(approvalHistoryEntry(item, [{ ...row, status }]).status, label);
  }
});

test("missing, partial, malformed and mismatched history cannot imply resolution", () => {
  for (const rows of [[], [{ ...row, id: "other" }], [{ ...row, bot_id: "other" }], [{ ...row, status: "unexpected" }]]) {
    const entry = approvalHistoryEntry(item, rows);
    assert.equal(entry.status, "Status unavailable");
    assert.equal(entry.resolved, false);
    assert.equal(entry.pending, false);
  }
  assert.equal(approvalHistoryEntry({ ...item, metadata: null }, [row]).status, "Status unavailable");
  assert.equal(approvalHistoryEntry(item, []).context, item.body);
});

test("pending decisions remain pinned independent of history and read state", () => {
  const notices = [{ ...item, id: "pending", readAt: new Date().toISOString() }];
  assert.deepEqual(visibleApprovalFeedItems(notices, new Set(["request-1"])), []);
  assert.equal(approvalHistoryEntry(item, [{ ...row, status: "pending" }]).status, "Pending · check request");
  // An empty pending store is not evidence of a decision.
  assert.equal(visibleApprovalFeedItems(notices, new Set()).length, 1);
  assert.equal(approvalHistoryEntry(item, []).status, "Status unavailable");
});

test("history reads all states bounded to 200, with owner scoping and no store mutations", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input), "https://example.test");
    assert.equal(url.pathname, "/api/chat/approvals");
    assert.equal(url.searchParams.get("userId"), "sample-user");
    assert.equal(url.searchParams.get("status"), "all");
    assert.equal(url.searchParams.get("limit"), "200");
    return Response.json({ requests: [row], total: 400 });
  });
  assert.deepEqual(await loadApprovalHistory("sample-user"), [row]);
});

test("failed or invalid history is an error, not an empty successful snapshot", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ requests: [] }, { status: 502 }));
  await assert.rejects(loadApprovalHistory("sample-user"), /Failed/);
  fetch.mock.mockImplementation(async () => Response.json({ detail: "unavailable" }));
  await assert.rejects(loadApprovalHistory("sample-user"), /Invalid/);
});
