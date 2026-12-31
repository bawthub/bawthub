import assert from "node:assert/strict";
import test from "node:test";

import { handleToolEnd, handleToolStart, handleToolWithdrawn } from "./unifiedToolEventHandlers";
import type { ToolEndEvent, ToolStartEvent } from "./unifiedEventTypes";
import { withToolDraft } from "./toolDrafts";
import { useChatStore } from "./useChatStore";

const BOT_ID = "snark";
const MESSAGE_ID = "msg-tool-correlation";
const TURN_ID = "turn-tool-correlation";

function resetStore(): void {
  useChatStore.setState({ bots: {} });
  useChatStore.getState().upsertMessage(BOT_ID, {
    id: MESSAGE_ID,
    role: "user",
    content: "run parallel tools",
    timestamp: new Date(0).toISOString(),
  });
}

function start(callId: string, toolUseId: string, ts: number): ToolStartEvent {
  return {
    _type: "tool_event",
    event: "tool_start",
    turn_id: TURN_ID,
    trigger_message_id: MESSAGE_ID,
    bot_id: BOT_ID,
    user_id: "operator",
    tool_name: "Bash",
    arguments: { command: callId },
    call_id: callId,
    tool_use_id: toolUseId,
    iteration: 1,
    ts,
  };
}

function end(callId: string, toolUseId: string, result: string, ts: number): ToolEndEvent {
  return {
    _type: "tool_event",
    event: "tool_end",
    turn_id: TURN_ID,
    trigger_message_id: MESSAGE_ID,
    bot_id: BOT_ID,
    user_id: "operator",
    tool_name: "Bash",
    call_id: callId,
    tool_use_id: toolUseId,
    result,
    iteration: 1,
    ts,
  };
}

test("tool_end prefers tool_use_id when call_id points at a parallel sibling", () => {
  resetStore();
  handleToolStart(start("call-a", "tool-a", 1));
  handleToolStart(start("call-b", "tool-b", 2));

  handleToolEnd(end("call-b", "tool-a", "result-a", 3));

  const calls = useChatStore.getState().getBotState(BOT_ID).activityByMessageId[MESSAGE_ID];
  const first = calls.find((call) => call.toolUseId === "tool-a");
  const second = calls.find((call) => call.toolUseId === "tool-b");

  assert.equal(first?.status, "completed");
  assert.equal(first?.result, "result-a");
  assert.equal(first?.callId, "call-a");
  assert.equal(second?.status, "pending");
  assert.equal(second?.result, null);
});

test("contradictory call_id never completes a different tool_use_id", () => {
  resetStore();
  handleToolStart(start("call-b", "tool-b", 1));

  handleToolEnd(end("call-b", "tool-a", "result-a", 2));

  const calls = useChatStore.getState().getBotState(BOT_ID).activityByMessageId[MESSAGE_ID];
  const second = calls.find((call) => call.toolUseId === "tool-b");

  assert.equal(second?.status, "pending");
  assert.equal(second?.result, null);
});

test("tool_end preserves full-result metadata on the live card", () => {
  resetStore();
  handleToolStart(start("call-a", "tool-a", 1));
  const event = end("call-a", "tool-a", "preview", 2);
  event.result_meta = {
    record_id: 581,
    preview_chars: 7,
    total_chars: 19_000,
    complete: true,
    available: true,
  };

  handleToolEnd(event);

  const [call] = useChatStore.getState().getBotState(BOT_ID).activityByMessageId[MESSAGE_ID];
  assert.deepEqual(call.resultMeta, {
    recordId: 581,
    previewChars: 7,
    totalChars: 19_000,
    totalBytes: undefined,
    totalTokens: undefined,
    skillContextTokens: undefined,
    sha256: undefined,
    contentType: undefined,
    complete: true,
    available: true,
    legacy: false,
  });
});

test("a later metadata-free update cannot erase the full-result locator", () => {
  resetStore();
  handleToolStart(start("call-a", "tool-a", 1));
  const rich = end("call-a", "tool-a", "preview", 2);
  rich.result_meta = {
    record_id: 581,
    preview_chars: 7,
    total_chars: 19_000,
    complete: true,
    available: true,
  };
  handleToolEnd(rich);
  handleToolEnd(end("call-a", "tool-a", "preview replay", 3));

  const [call] = useChatStore.getState().getBotState(BOT_ID).activityByMessageId[MESSAGE_ID];
  assert.equal(call.resultMeta?.recordId, 581);
  assert.equal(call.resultMeta?.totalChars, 19_000);
  assert.equal(call.resultMeta?.available, true);
});

test("a pending row shows the args as written and the real start finalizes them", () => {
  // TASK-3670: drafts refill the row in order; nothing after the real start.
  resetStore();
  const draft = (seq: number, args: Record<string, unknown>): ToolStartEvent => ({
    ...start("call-p", "tool-p", seq + 1), pending: true, args_seq: seq, arguments: args, exec_tracked: true,
  });
  const rows = () => Object.values(useChatStore.getState().getBotState(BOT_ID).activityByMessageId)
    .flat().filter((c) => c.callId === "call-p");
  const shown = () => rows().map((c) => withToolDraft(c).arguments);
  const long = `cat <<'EOF'\n${"hello\n".repeat(60)}`;
  handleToolStart(draft(0, {}));
  handleToolStart(draft(2, { command: "cat <<'EOF'\nhel" }));
  assert.deepEqual(shown(), [{ command: "cat <<'EOF'\nhel" }]);
  handleToolStart(draft(1, { command: "cat" }));
  assert.deepEqual(shown(), [{ command: "cat <<'EOF'\nhel" }]);

  // TASK-3759: long text that only grows never writes to the chat store.
  const before = useChatStore.getState().bots;
  handleToolStart(draft(3, { command: long }));
  handleToolStart(draft(4, { command: `${long}more` }));
  assert.equal(useChatStore.getState().bots, before);
  assert.deepEqual(shown(), [{ command: `${long}more` }]);

  // The composer status and the agent dock read a description from the row.
  handleToolStart(draft(5, { command: `${long}more`, description: "Write the file" }));
  assert.equal((rows()[0].arguments as { description?: string }).description, "Write the file");
  handleToolStart(draft(4, { command: long }));
  assert.equal(rows()[0].argsSeq, 5);

  handleToolStart({ ...start("call-p", "tool-p", 9), arguments: { command: "cat <<'EOF'\nhello\nEOF" } });
  handleToolStart(draft(6, { command: "stale" }));
  assert.deepEqual(shown(), [{ command: "cat <<'EOF'\nhello\nEOF" }]);
});

test("a stopped call keeps the newest text and rejects replayed drafts", () => {
  resetStore();
  const draft = (seq: number, text: string): ToolStartEvent => ({
    ...start("call-s", "tool-s", seq + 1), pending: true, args_seq: seq, arguments: { command: text.repeat(300) }, exec_tracked: true,
  });
  const shown = () => Object.values(useChatStore.getState().getBotState(BOT_ID).activityByMessageId)
    .flat().filter((c) => c.callId === "call-s").map((c) => [c.status, withToolDraft(c).arguments]);
  handleToolStart(draft(0, "a"));
  handleToolStart(draft(8, "b"));
  useChatStore.getState().resolvePendingActivity(BOT_ID);
  handleToolStart(draft(4, "c"));
  assert.deepEqual(shown(), [["interrupted", { command: "b".repeat(300) }]]);
});

test("a withdrawn call loses its row; one that started keeps it", () => {
  // TASK-5024: a response that dies mid-call never sent the half-written one.
  resetStore();
  const draft = (id: string): ToolStartEvent => ({
    ...start(`call-${id}`, `tool-${id}`, 1), pending: true, args_seq: 0, arguments: { command: "rm" }, exec_tracked: true,
  });
  const withdraw = (id: string) => handleToolWithdrawn({
    _type: "tool_event", event: "tool_withdrawn", turn_id: "turn", bot_id: BOT_ID, tool_name: "Bash",
    call_id: `call-${id}`, tool_use_id: `tool-${id}`, ts: 2,
  });
  const shown = () => Object.values(useChatStore.getState().getBotState(BOT_ID).activityByMessageId)
    .flat().map((c) => c.callId);
  handleToolStart(draft("x"));
  handleToolStart(draft("y"));
  handleToolStart(start("call-y", "tool-y", 2));
  withdraw("x");
  withdraw("y");
  assert.deepEqual(shown(), ["call-y"]);
});
