import assert from "node:assert/strict";
import test from "node:test";
import { useChatStore } from "./useChatStore";
import { handleToolApprovalRequired } from "./unifiedApprovalHandlers";
import { handleToolStart, handleToolEnd } from "./unifiedToolEventHandlers";
import { useApprovalModalStore } from "./useApprovalModalStore";
import { approvalRequestIdForCall } from "./approvalMatch";
import { turnToolCalls } from "./interleave";
import { buildTurnModel } from "./turnModel";
import { hydrateApprovalRows } from "./approvalHost";
import { isUnresolvedTurnBucket } from "./activity/orphanActivity";

const bot = "approval-test";
const source = "continuation-message";
const interrupt = "interrupt-message";
const turn = "turn-approval-cont-test";
const requestId = "mcp-appr-test";
const toolUseId = "toolu-original";
const event = {
  _type: "tool_approval_required" as const,
  bot_id: bot, user_id: "operator", turn_id: turn,
  trigger_message_id: source, request_id: requestId, tool_use_id: toolUseId,
  tool_name: "ops_run", arguments: { operation: "test.no-execution" }, ts: 1,
};

function reset() {
  useChatStore.setState({ bots: {}, pendingApprovalsByBot: {} });
  const store = useChatStore.getState();
  store.upsertMessage(bot, { id: source, role: "user", content: "continuation", timestamp: 1 });
  store.upsertMessage(bot, { id: "answer", role: "assistant", content: "Approval needed", replyToMessageId: source, timestamp: 3 });
}

function renderedCalls() {
  const state = useChatStore.getState().getBotState(bot);
  const calls = turnToolCalls(state.messages, state.messages.findIndex(m => m.id === "answer"), state.activityByMessageId) ?? [];
  return buildTurnModel({ content: "Approval needed", calls, streaming: false }).items
    .flatMap(item => item.kind === "toolrun" ? item.calls.map(c => c.call) : []);
}

function assertOneVisibleApproval() {
  const bucket = useChatStore.getState().pendingApprovalsByBot[bot];
  const hosts = renderedCalls().filter(c => approvalRequestIdForCall(bucket, c, bot) === requestId);
  assert.equal(hosts.length, 1);
}

test("approval moves an existing orphaned interrupt tool into its canonical visible turn", () => {
  reset();
  handleToolStart({ ...event, _type: "tool_event", event: "tool_start", trigger_message_id: interrupt,
    iteration: 1, text_offset: 0, call_id: "call-compat", tool_name: "mcp__bawthub__ops_run" });
  handleToolApprovalRequired(event);
  handleToolEnd({ ...event, _type: "tool_event", event: "tool_end", trigger_message_id: interrupt,
    iteration: 1, call_id: "call-compat", tool_name: "mcp__bawthub__ops_run", result: { status: "approval_required" } });
  assertOneVisibleApproval();
  const state = useChatStore.getState().getBotState(bot);
  assert.equal(state.activityByMessageId[interrupt]?.length ?? 0, 0);
  assert.equal(state.activityByMessageId[source][0].callId, "call-compat");
  useApprovalModalStore.getState().closeApproval();
  assertOneVisibleApproval();
  handleToolApprovalRequired(event);
  assert.equal(useApprovalModalStore.getState().open, null, "replay must respect popup dismissal");
  assertOneVisibleApproval();
});

test("cold-start hydration materializes a renderable host without opening the popup", () => {
  reset();
  const row = { id: requestId, bot_id: bot, user_id: "operator", status: "pending",
    turn_id: turn, trigger_message_id: source, tool_use_id: toolUseId,
    tool_name: "ops_run", tool_arguments: event.arguments, created_at: "2026-09-26T15:46:48Z" };
  const modalBefore = useApprovalModalStore.getState();
  hydrateApprovalRows(bot, [row]);
  hydrateApprovalRows(bot, [row]);
  assertOneVisibleApproval();
  assert.equal(useApprovalModalStore.getState(), modalBefore);
});

test("history merges the real SDK call into a hydrated host without duplicates", () => {
  reset();
  hydrateApprovalRows(bot, [{ id: requestId, status: "pending", turn_id: turn,
    trigger_message_id: source, tool_use_id: toolUseId, tool_name: "ops_run" }]);
  useChatStore.getState().mergeActivity(bot, { [source]: [{
    key: "history-call", messageId: source, turnId: turn, toolUseId,
    callId: "call-compat", name: "mcp__bawthub__ops_run", index: 6, iteration: 1,
    createdAt: "2026-09-26T15:46:48Z", status: "completed", arguments: event.arguments,
    result: { status: "approval_required" }, textOffset: 0,
  }] });
  assert.equal(renderedCalls().length, 1);
  assertOneVisibleApproval();
  assert.equal(renderedCalls()[0].name, "mcp__bawthub__ops_run");
});

test("hydration after history keeps the real completed call and its offset", () => {
  reset();
  useChatStore.getState().upsertToolCall(bot, source, {
    messageId: source, turnId: turn, name: "mcp__bawthub__ops_run", toolUseId,
    callId: "call-compat", status: "completed", result: "approval_required", textOffset: 7,
  });
  hydrateApprovalRows(bot, [{ id: requestId, status: "pending", turn_id: turn,
    trigger_message_id: source, tool_use_id: toolUseId, tool_name: "ops_run" }]);
  assertOneVisibleApproval();
  assert.equal(renderedCalls()[0].status, "completed");
  assert.equal(renderedCalls()[0].textOffset, 7);
});

test("missing canonical anchor waits for history instead of borrowing an unrelated stream", () => {
  reset();
  useChatStore.getState().setMessages(bot, [{ id: "unrelated", role: "user", content: "other" }]);
  useChatStore.getState().setActiveStreamMessageId(bot, "unrelated");
  hydrateApprovalRows(bot, [{ id: requestId, status: "pending", turn_id: turn,
    trigger_message_id: source, tool_use_id: toolUseId, tool_name: "ops_run" }]);
  const calls = useChatStore.getState().getBotState(bot).activityByMessageId[source];
  assert.equal(isUnresolvedTurnBucket(source, calls), false);
  assert.equal(isUnresolvedTurnBucket(turn, calls), true, "raw turn buckets retain legacy fallback");
  useChatStore.getState().upsertMessage(bot, { id: source, role: "user", content: "continuation", timestamp: 1 });
  useChatStore.getState().upsertMessage(bot, { id: "answer", role: "assistant", content: "Approval needed", replyToMessageId: source, timestamp: 3 });
  assertOneVisibleApproval();
});

test("hydration ignores resolved requests and other bots", () => {
  reset();
  hydrateApprovalRows(bot, [
    { id: requestId, status: "approved", turn_id: turn, trigger_message_id: source },
    { id: "other", bot_id: "other-bot", status: "pending", turn_id: turn, trigger_message_id: source },
  ]);
  assert.equal(renderedCalls().length, 0);
});
