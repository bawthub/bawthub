import assert from "node:assert/strict";
import test from "node:test";

import { handleToolEnd, handleToolStart } from "./unifiedToolEventHandlers";
import type { ToolEndEvent, ToolStartEvent } from "./unifiedEventTypes";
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
