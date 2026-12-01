import assert from "node:assert/strict";
import test from "node:test";

import { useChatStore } from "./useChatStore";
import { handleApprovalResolved, handleToolApprovalRequired } from "./unifiedApprovalHandlers";
import { approvalRequestIdForCall, chooseApprovalHostCall } from "./approvalMatch";
import type { ToolApprovalRequiredEvent } from "./unifiedEventTypes";
import type { ToolActivityCall } from "./activity/agentActivity";
import type { PendingApproval } from "./useChatStore";

// Regression coverage for the bug where the approval POPUP rendered live but the
// INLINE card (ClaudeToolBody) only appeared after a DB-backed history reload.
// Root cause: for a turn denied at the PreToolUse gate, no tool_start/tool_end
// ever fired, so no ToolActivityCall host existed for the inline card to mount
// in. handleToolApprovalRequired now materializes that host card through the
// same upsert path the streaming events use. These tests pin that behavior.

function resetStore() {
  useChatStore.setState({ bots: {} });
}

function simulateSend(botId: string, userMessageId: string) {
  const store = useChatStore.getState();
  store.setActiveStreamMessageId(botId, userMessageId);
  store.setLastStreamUserMsgId(botId, userMessageId);
  store.upsertMessage(botId, {
    id: userMessageId,
    role: "user",
    content: "do the thing",
    timestamp: new Date().toISOString(),
  });
}

function makeApprovalEvent(
  botId: string,
  turnId: string,
  requestId: string,
  triggerMessageId: string,
): ToolApprovalRequiredEvent {
  return {
    _type: "tool_approval_required",
    turn_id: turnId,
    trigger_message_id: triggerMessageId,
    bot_id: botId,
    user_id: "operator",
    request_id: requestId,
    tool_use_id: requestId,
    tool_name: "Bash",
    arguments: { command: "rm -rf /tmp/x" },
    subject: "rm -rf /tmp/x",
    prompt: "Allow this command?",
    severity: "high",
    ts: 1773105181,
  };
}

function bucketFor(botId: string, msgId: string) {
  return useChatStore.getState().getBotState(botId).activityByMessageId[msgId] ?? [];
}

test("approval required materializes an inline host card keyed by request_id", () => {
  resetStore();
  simulateSend("vex", "local-user-1");

  handleToolApprovalRequired(makeApprovalEvent("vex", "turn-1", "toolu_abc", "local-user-1"));

  // The pending-approval state landed (drives both popup + inline render).
  const pending = useChatStore.getState().pendingApprovalsByBot["vex"];
  assert.ok(pending?.["toolu_abc"], "pending approval stored under request_id");

  // And a host activity card now exists so ClaudeToolBody can mount the inline
  // ApprovalCard live — without waiting for a DB reload.
  const cards = bucketFor("vex", "local-user-1");
  const host = cards.find((c) => c.toolUseId === "toolu_abc");
  assert.ok(host, "host activity card exists with toolUseId == request_id");
  assert.equal(host.status, "pending", "gated call is pending, not completed");
  assert.equal(host.name, "Bash");
});

test("approval required is idempotent — repeated events do not duplicate the host card", () => {
  resetStore();
  simulateSend("vex", "local-user-1");

  const ev = makeApprovalEvent("vex", "turn-1", "toolu_abc", "local-user-1");
  handleToolApprovalRequired(ev);
  handleToolApprovalRequired(ev);
  handleToolApprovalRequired(ev);

  const hosts = bucketFor("vex", "local-user-1").filter((c) => c.toolUseId === "toolu_abc");
  assert.equal(hosts.length, 1, "exactly one host card despite three events");
});

// ---- single-assignment matcher (the 7-cards-for-1-request bug) ----------

function call(partial: Partial<ToolActivityCall>): ToolActivityCall {
  return {
    key: partial.key ?? `k-${partial.index ?? 0}`,
    turnId: partial.turnId ?? "turn-1",
    messageId: partial.messageId ?? "local-user-1",
    createdAt: partial.createdAt ?? "2026-06-26T00:00:00Z",
    index: partial.index ?? 0,
    iteration: partial.iteration ?? 1,
    name: partial.name ?? "Bash",
    arguments: partial.arguments ?? null,
    result: partial.result ?? null,
    status: partial.status ?? "completed",
    toolUseId: partial.toolUseId,
  } as ToolActivityCall;
}

function approval(partial: Partial<PendingApproval>): PendingApproval {
  return {
    requestId: partial.requestId ?? "toolu_x",
    toolName: partial.toolName ?? "Bash",
    arguments: partial.arguments ?? null,
    subject: partial.subject ?? "",
    label: partial.label ?? "",
    prompt: "",
    severity: "high",
    policyId: null,
    turnId: partial.turnId ?? "turn-1",
    receivedAt: 0,
  };
}

test("one pending approval attaches to exactly ONE card in a multi-call turn", () => {
  resetStore();
  // A turn with 3 Bash + 2 Read, all history-reconstructed (no toolUseId) —
  // the exact shape that rendered identical approval cards on every one. Distinct
  // callIds keep them separate cards (as history reconstruction does).
  const seed = [
    { callId: "c0", index: 0, name: "Bash" },
    { callId: "c1", index: 1, name: "Read" },
    { callId: "c2", index: 2, name: "Bash" },
    { callId: "c3", index: 3, name: "Read" },
    { callId: "c4", index: 4, name: "Bash" },
  ];
  for (const s of seed) {
    useChatStore.getState().upsertToolCall("loopy", "local-user-1", {
      ...call({ key: `k-${s.callId}`, index: s.index, name: s.name }),
      messageId: "local-user-1",
      callId: s.callId,
    });
  }
  const stored = useChatStore.getState().getBotState("loopy").activityByMessageId["local-user-1"];
  assert.equal(stored.length, 5, "all 5 cards stored distinctly");
  const bucket = { toolu_x: approval({ requestId: "toolu_x", toolName: "Bash", turnId: "turn-1" }) };

  const matched = stored.filter((c) => approvalRequestIdForCall(bucket, c, "loopy") === "toolu_x");
  assert.equal(matched.length, 1, "exactly one card owns the approval (was 7)");
  assert.equal(matched[0].name, "Bash", "never a Read card");
  assert.equal(matched[0].callId, "c4", "the turn's LAST Bash (the gated call ends the turn)");
});

test("approval never attaches to a different tool when no same-tool card exists", () => {
  const calls = [call({ key: "r0", index: 0, name: "Read" })];
  const host = chooseApprovalHostCall(approval({ toolName: "Bash", turnId: "turn-1" }), calls);
  assert.equal(host, undefined, "no Bash card -> render nothing inline (popup still covers it)");
});

test("exact tool_use_id wins over the turn fallback", () => {
  resetStore();
  useChatStore.getState().upsertToolCall("loopy", "local-user-1", {
    ...call({ key: "k-c0", index: 0, name: "Bash", toolUseId: "toolu_gated" }),
    messageId: "local-user-1", callId: "c0",
  });
  useChatStore.getState().upsertToolCall("loopy", "local-user-1", {
    ...call({ key: "k-c1", index: 1, name: "Bash" }),
    messageId: "local-user-1", callId: "c1",
  });
  const stored = useChatStore.getState().getBotState("loopy").activityByMessageId["local-user-1"];
  const bucket = { toolu_gated: approval({ requestId: "toolu_gated", toolName: "Bash", turnId: "turn-1" }) };
  const matched = stored.filter((c) => approvalRequestIdForCall(bucket, c, "loopy") === "toolu_gated");
  assert.equal(matched.length, 1);
  assert.equal(matched[0].toolUseId, "toolu_gated", "the exact tool_use_id card, not the last call");
});

test("approval required does not duplicate an existing real tool card", () => {
  resetStore();
  simulateSend("vex", "local-user-1");

  // A real tool_start already created the card (tool ran, then needed approval).
  useChatStore.getState().upsertToolCall("vex", "local-user-1", {
    messageId: "local-user-1",
    turnId: "turn-1",
    name: "Bash",
    arguments: { command: "rm -rf /tmp/x" },
    callId: "call_real",
    toolUseId: "toolu_abc",
    status: "pending",
    createdAt: new Date(1773105180000).toISOString(),
  });

  handleToolApprovalRequired(makeApprovalEvent("vex", "turn-1", "toolu_abc", "local-user-1"));

  const hosts = bucketFor("vex", "local-user-1").filter((c) => c.toolUseId === "toolu_abc");
  assert.equal(hosts.length, 1, "reuses the existing real card, no duplicate");
  assert.equal(hosts[0].callId, "call_real", "the real card is preserved");
});

test("MCP approval uses its original tool id and resolves that card in place", () => {
  resetStore();
  simulateSend("loopy", "local-user-1");
  useChatStore.getState().upsertToolCall("loopy", "local-user-1", {
    messageId: "local-user-1",
    turnId: "turn-1",
    name: "mcp__bawthub__ops_run",
    arguments: { operation: "llm-bawt.restart-bridge" },
    callId: "call_real",
    toolUseId: "call_original",
    status: "completed",
    result: { status: "approval_required" },
  });

  const required = makeApprovalEvent(
    "loopy", "turn-1", "mcp-appr-1", "local-user-1",
  );
  required.tool_name = "mcp__bawthub__ops_run";
  required.tool_use_id = "call_original";
  handleToolApprovalRequired(required);

  let calls = bucketFor("loopy", "local-user-1");
  assert.equal(calls.length, 1, "does not create a fake mcp-appr tool card");
  assert.equal(
    approvalRequestIdForCall(
      useChatStore.getState().pendingApprovalsByBot.loopy,
      calls[0],
      "loopy",
    ),
    "mcp-appr-1",
  );

  handleApprovalResolved({
    _type: "approval_resolved",
    bot_id: "loopy",
    user_id: "operator",
    request_id: "mcp-appr-1",
    turn_id: "turn-1",
    status: "approved",
    tool_use_id: "call_original",
    result: { operation: "llm-bawt.restart-bridge", state: "accepted" },
    is_error: false,
    ts: 1773105182,
  });

  calls = bucketFor("loopy", "local-user-1");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].status, "completed");
  assert.deepEqual(calls[0].result, {
    operation: "llm-bawt.restart-bridge",
    state: "accepted",
  });
  assert.equal(calls[0].approvalRequestId, "mcp-appr-1");
  assert.equal(useChatStore.getState().pendingApprovalsByBot.loopy, undefined);
});

test("approved ops_run awaiting admission records the decision without a null result", () => {
  resetStore();
  simulateSend("loopy", "local-user-1");
  const placeholder = { status: "approval_required" };
  useChatStore.getState().upsertToolCall("loopy", "local-user-1", {
    messageId: "local-user-1",
    turnId: "turn-1",
    name: "mcp__bawthub__ops_run",
    arguments: { operation: "llm-bawt.restart-app" },
    callId: "call_real",
    toolUseId: "call_original",
    status: "completed",
    result: placeholder,
  });
  const required = makeApprovalEvent("loopy", "turn-1", "mcp-appr-2", "local-user-1");
  required.tool_name = "mcp__bawthub__ops_run";
  required.tool_use_id = "call_original";
  handleToolApprovalRequired(required);

  // TASK-1220: the resolve fanout omits `result` and carries a pending state.
  handleApprovalResolved({
    _type: "approval_resolved",
    bot_id: "loopy",
    user_id: "operator",
    request_id: "mcp-appr-2",
    turn_id: "turn-1",
    status: "approved",
    tool_use_id: "call_original",
    execution_state: "pending",
    ts: 1773105182,
  });

  const calls = bucketFor("loopy", "local-user-1");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].result, placeholder, "result is never replaced with null");
  assert.equal(calls[0].approvalStatus, "approved");
  assert.equal(calls[0].approvalRequestId, "mcp-appr-2");
  assert.equal(useChatStore.getState().pendingApprovalsByBot.loopy, undefined);
});
