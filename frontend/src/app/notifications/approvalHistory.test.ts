import assert from "node:assert/strict";
import test from "node:test";
import { approvalHistoryEntry, historyMissesApprovals, loadApprovalHistory, patchApprovalHistory, type ApprovalHistoryRow, type ApprovalNotice } from "./approvalHistory";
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
  assert.equal(entry.resolution, "Decided by reviewer");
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
    bots.push(url.searchParams.get("botId"));
    return Response.json({ requests: [row], total: 400 });
  });
  const bots: (string | null)[] = [];
  assert.deepEqual(await loadApprovalHistory("sample-user"), [row]);
  assert.deepEqual(await loadApprovalHistory("sample-user", "worker"), [row]);
  assert.deepEqual(bots, [null, "worker"]);
});

test("failed or invalid history is an error, not an empty successful snapshot", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ requests: [] }, { status: 502 }));
  await assert.rejects(loadApprovalHistory("sample-user"), /Failed/);
  fetch.mock.mockImplementation(async () => Response.json({ detail: "unavailable" }));
  await assert.rejects(loadApprovalHistory("sample-user"), /Invalid/);
});

test("TASK-3183: a relayed resolution patches the history row it names", async () => {
  const { patchApprovalHistory, onApprovalResolution } = await import("./approvalHistory");
  const rows = [{ id: "r1", bot_id: "bot-a", status: "pending" }, { id: "r2", bot_id: "bot-a", status: "pending" }] as never[];
  const next = patchApprovalHistory(rows, { bot_id: "bot-a", request_id: "r1", status: "approved", resolved_by_bot: "bot-b", ts: 1 })!;
  assert.equal((next[0] as { status: string }).status, "approved");
  assert.equal((next[0] as { resolved_by_bot: string }).resolved_by_bot, "bot-b");
  assert.equal(next[1], rows[1]);
  assert.equal(patchApprovalHistory(rows, { bot_id: "bot-x", request_id: "r1", status: "denied" }), rows);
  const win = new EventTarget();
  const seen: string[] = [];
  const off = onApprovalResolution((r) => seen.push(r.status), win);
  win.dispatchEvent(new CustomEvent("app:approval-resolved", { detail: { bot_id: "b", request_id: "r", status: "denied" } }));
  win.dispatchEvent(new CustomEvent("app:approval-resolved", { detail: { bot_id: "b" } }));
  off();
  assert.deepEqual(seen, ["denied"]);
});

test("codex r1 blocker 4: a resolution or entry for a request the loaded history lacks is detected for a re-read", () => {
  const fresh = { bot_id: "worker", request_id: "request-2", status: "approved" };
  const rows = [row];
  assert.equal(patchApprovalHistory(rows, fresh), rows, "unchanged rows tell the bell to re-read");
  const newItem = { botId: "worker", metadata: { type: "approval", requestId: "request-2" } };
  assert.equal(historyMissesApprovals(rows, [newItem]), true);
  assert.equal(historyMissesApprovals(rows, [{ botId: "worker", metadata: item.metadata }]), false);
  assert.equal(historyMissesApprovals(undefined, [newItem]), false, "unloaded history is read on open");
  assert.equal(historyMissesApprovals(rows, [{ botId: "worker", metadata: { messageId: "m" } }]), false);
});
