import { strict as assert } from "node:assert";
import { afterEach, beforeEach, mock, test } from "node:test";

import { createCrossBotApprovalsSync } from "../notifications/crossBotApprovalsSync";
import type { ApprovalApiRow } from "./approvalHost";
import { handleApprovalResolved } from "./unifiedApprovalHandlers";
import { useChatStore, type PendingApproval } from "./useChatStore";
import { handleSessionReset } from "./useUnifiedEventStream";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

/**
 * TASK-1366: a session reset never touches pending approvals; client approval
 * state changes only via approval events. MCP approvals
 * (continuation_owner=server) survive the reset. Server-side resolution of
 * native harness approvals the reset kills is future work (TASK-1367), dormant
 * while native require_approval is disabled; these tests model it only as an
 * approval_resolved event.
 */
const T0 = 1_800_000_000_000;
const BOT = "snark";

function approval(requestId: string, receivedAt: number): PendingApproval {
  return {
    requestId, toolName: "ops_run", arguments: {}, subject: "", label: "", prompt: "",
    severity: "high", policyId: null, turnId: null, receivedAt,
  };
}
const row = (id: string): ApprovalApiRow =>
  ({ id, bot_id: BOT, status: "pending", tool_name: "ops_run", created_at: new Date(T0).toISOString() }) as ApprovalApiRow;
const ids = (bot = BOT) => Object.keys(useChatStore.getState().pendingApprovalsByBot[bot] ?? {}).sort();
const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };
const reset = () => handleSessionReset({
  _type: "session_reset", bot_id: BOT, user_id: "operator", session_key: `${BOT}:operator`, had_session: true, ts: Date.now(),
});
const resolved = (requestId: string) => handleApprovalResolved({
  _type: "approval_resolved", bot_id: BOT, user_id: "operator", request_id: requestId, status: "cancelled", ts: Date.now(),
});

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: T0 });
  useChatStore.setState({ pendingApprovalsByBot: {} });
});
afterEach(() => { mock.timers.reset(); });

test("session_reset leaves pending approvals in place and triggers no refetch", () => {
  useChatStore.getState().setPendingApproval(BOT, approval("mcp-appr-1", T0 - 10 * 60_000));
  useChatStore.getState().setPendingApproval(BOT, approval("harness-1", T0));
  let refreshes = 0;
  const onRefresh = () => { refreshes += 1; };
  window.addEventListener("approvals:refresh", onRefresh);

  reset();

  window.removeEventListener("approvals:refresh", onRefresh);
  assert.deepEqual(ids(), ["harness-1", "mcp-appr-1"], "the reset does not drop any approval");
  assert.equal(refreshes, 0, "no refetch band-aid: the reset is not an approval event");
});

test("approval_resolved after the reset (e.g. future TASK-1367 native resolution) clears only that card", () => {
  useChatStore.getState().setPendingApproval(BOT, approval("mcp-appr-1", T0 - 10 * 60_000));
  useChatStore.getState().setPendingApproval(BOT, approval("harness-1", T0));

  reset();
  resolved("harness-1");

  assert.deepEqual(ids(), ["mcp-appr-1"]);
});

test("one bot's reset leaves other bots' approvals untouched", () => {
  useChatStore.getState().setPendingApproval("byte", approval("byte-appr", T0));
  useChatStore.getState().setPendingApproval(BOT, approval("mcp-appr-1", T0));

  reset();

  assert.deepEqual(ids("byte"), ["byte-appr"]);
  assert.deepEqual(ids(), ["mcp-appr-1"]);
});

test("a hydration in flight across reset + approval_resolved cannot resurrect the resolved card", async () => {
  useChatStore.getState().setPendingApproval(BOT, approval("mcp-appr-1", T0 - 10 * 60_000));
  useChatStore.getState().setPendingApproval(BOT, approval("harness-1", T0 - 10 * 60_000));
  const pending: Array<(rows: ApprovalApiRow[]) => void> = [];
  const fetchRows = mock.fn(() => new Promise<ApprovalApiRow[]>((resolve) => { pending.push(resolve); }));
  const sync = createCrossBotApprovalsSync([BOT], { fetchRows, isHidden: () => false });

  const inFlight = sync.load(); // e.g. a focus hydration started before the reset
  reset();
  resolved("harness-1");
  pending.shift()!([row("mcp-appr-1"), row("harness-1")]); // stale: taken before the server resolved it
  await inFlight;
  await flush();

  assert.deepEqual(ids(), ["mcp-appr-1"], "snapshot race guards (generation + bucket reference) reject the stale snapshot");
  sync.dispose();
});
