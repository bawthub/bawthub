// TASK-936: an approval-gated call on an approval-continuation turn that the
// user steered mid-flight. Live tool/text events carry the steer (interrupt)
// message id while the approval, turn log and history reply link all use the
// canonical continuation source. The card must stay in exactly one visible
// place through popup dismissal, completion and a hard reload.
import assert from "node:assert/strict";
import test from "node:test";
import { handleTurnStart } from "./commitServerOriginatedTurn";
import { handleTextDelta, handleTurnComplete } from "./useUnifiedEventStream";
import { handleToolStart, handleToolEnd } from "./unifiedToolEventHandlers";
import { handleToolApprovalRequired } from "./unifiedApprovalHandlers";
import { useChatStore } from "./useChatStore";
import { useApprovalModalStore } from "./useApprovalModalStore";
import { approvalRequestIdForCall } from "./approvalMatch";
import { hydrateApprovalRows } from "./approvalHost";
import { mapToolEventsByHistoryMessages, type ToolCallEvent } from "./activity/agentActivity";
import { turnToolCalls } from "./interleave";
import { setCurrentDisplayedThread, __resetCurrentDisplayedThreadForTests } from "./threads/currentDisplayedThread";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

const bot = "approval-steer-test";
const source = "continuation-source"; // [LLM_BAWT_MCP_TOOL_RESULT] synthetic user row
const steer = "steer-message"; // user interrupt with interrupt_source_message_id=source
const turn = "turn-approval-cont-steer";
const assistant = "continuation-assistant";
const requestId = "mcp-appr-steer";
const base = { bot_id: bot, user_id: "operator", session_id: "session", turn_id: turn };
const approval = {
  ...base, _type: "tool_approval_required" as const, trigger_message_id: source,
  request_id: requestId, tool_use_id: "toolu-steer", tool_name: "ops_run",
  arguments: { operation: "test.no-execution" }, ts: 101,
};
const toolEvent = { ...base, _type: "tool_event" as const, trigger_message_id: steer, iteration: 1,
  text_offset: 0, call_id: "call-steer", tool_name: "mcp__bawthub__ops_run", tool_use_id: "toolu-steer", ts: 100.5 };

function reset() {
  useChatStore.setState({ bots: {}, pendingApprovalsByBot: {}, activeTurnsByBot: {}, turnCompletions: {} });
  useApprovalModalStore.setState({ open: null, dismissed: new Set() });
  __resetCurrentDisplayedThreadForTests();
  setCurrentDisplayedThread(bot, "session");
}

function visibleHosts(): number {
  const state = useChatStore.getState().getBotState(bot);
  const index = state.messages.findIndex((m) => m.id === assistant);
  assert.ok(index >= 0, "assistant reply must be committed");
  const pending = useChatStore.getState().pendingApprovalsByBot[bot];
  return (turnToolCalls(state.messages, index, state.activityByMessageId) ?? [])
    .filter((call) => call.approvalStatus || approvalRequestIdForCall(pending, call, bot) === requestId).length;
}

test("steered continuation: card survives popup dismissal and turn completion live", () => {
  reset();
  useChatStore.getState().upsertMessage(bot, { id: steer, role: "user", content: "oh ya how does op play in?", timestamp: 100 });
  handleTurnStart({ ...base, _type: "turn_start", trigger_message_id: source, assistant_message_id: assistant,
    role: "user", content: "[LLM_BAWT_MCP_TOOL_RESULT] ...", ts: 99 });
  handleTextDelta({ ...base, _type: "text_delta", trigger_message_id: steer, text_offset: 0, delta: "Checking. ", ts: 100.2 });
  handleToolStart({ ...toolEvent, event: "tool_start", arguments: approval.arguments });
  handleToolApprovalRequired(approval);
  handleToolEnd({ ...toolEvent, event: "tool_end", result: { status: "approval_required" } });
  handleTextDelta({ ...base, _type: "text_delta", trigger_message_id: steer, text_offset: 10, delta: "Approval needed.", ts: 102 });
  useApprovalModalStore.getState().closeApproval();
  handleTurnComplete({ ...base, _type: "turn_complete", status: "completed", ts: 110 });

  const state = useChatStore.getState().getBotState(bot);
  const reply = state.messages.find((m) => m.id === assistant);
  assert.equal(reply?.content, "Checking. Approval needed.", "pre-approval text is not stranded on the steer");
  assert.equal(reply?.replyToMessageId, source, "live reply link matches the persisted one");
  assert.equal(visibleHosts(), 1, "exactly one actionable card after dismissal + completion");
  assert.equal(useChatStore.getState().pendingApprovalsByBot[bot]?.[requestId]?.requestId, requestId);
  assert.equal(state.activityByMessageId[steer]?.length ?? 0, 0, "no duplicate host on the steer bucket");
});

test("hard reload rebuilds one card from history with its pending, then approved, status", () => {
  reset();
  const history = [
    { id: source, role: "user" as const, content: "[LLM_BAWT_MCP_TOOL_RESULT] ...", timestamp: 99 },
    { id: steer, role: "user" as const, content: "oh ya", interruptSourceMessageId: source, timestamp: 100 },
    { id: assistant, role: "assistant" as const, content: "Approval needed.", replyToMessageId: source, timestamp: 101 },
  ];
  const events = (status: string): ToolCallEvent[] => [{ turn_id: turn, message_id: source, created_at: "2026-09-26T15:46:48Z",
    tool_calls: [{ index: 6, iteration: 1, name: "mcp__bawthub__ops_run", call_id: "call-steer",
      tool_use_id: "toolu-steer", arguments: approval.arguments, result: { status: "approval_required" },
      status: "completed" as const, approval_request_id: requestId, approval_status: status }] }];
  const load = (status: string) => {
    useChatStore.getState().setMessages(bot, history);
    useChatStore.getState().mergeActivity(bot, mapToolEventsByHistoryMessages(events(status), history));
  };

  load("pending");
  hydrateApprovalRows(bot, [{ id: requestId, bot_id: bot, status: "pending", turn_id: turn,
    trigger_message_id: source, tool_use_id: "toolu-steer", tool_name: "ops_run" }]);
  assert.equal(useApprovalModalStore.getState().open, null, "reload must not re-pop the popup");
  assert.equal(visibleHosts(), 1);

  reset();
  load("approved");
  hydrateApprovalRows(bot, []);
  assert.equal(visibleHosts(), 1);
  const [call] = turnToolCalls(useChatStore.getState().getBotState(bot).messages, 2,
    useChatStore.getState().getBotState(bot).activityByMessageId) ?? [];
  assert.equal(call.approvalStatus, "approved");
});
