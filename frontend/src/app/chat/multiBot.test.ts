import assert from "node:assert/strict";
import test from "node:test";

import { useChatStore } from "./useChatStore";
import type { ToolStartEvent, ToolEndEvent } from "./useUnifiedEventStream";

// Re-implement handleToolStart/handleToolEnd exactly as in useUnifiedEventStream.ts
// so we can test the store logic without React/DOM.
function handleToolStart(event: ToolStartEvent): void {
  const store = useChatStore.getState();
  const bs = store.getBotState(event.bot_id);
  const umId = bs.activeStreamMessageId || bs.lastStreamUserMsgId || event.turn_id;
  store.upsertToolCall(event.bot_id, umId, {
    messageId: umId,
    turnId: event.turn_id,
    name: event.tool_name,
    arguments: event.arguments,
    callId: event.call_id,
    iteration: event.iteration,
    status: "pending",
    createdAt: new Date(event.ts * 1000).toISOString(),
  });
}

function handleToolEnd(event: ToolEndEvent): void {
  const store = useChatStore.getState();
  if (event.call_id) {
    const bs = store.getBotState(event.bot_id);
    for (const calls of Object.values(bs.activityByMessageId)) {
      if (calls.some((c) => c.callId === event.call_id)) {
        store.updateToolCallByCallId(event.bot_id, event.call_id, {
          result: event.result,
          status: "completed" as const,
        });
        return;
      }
    }
  }
  const bs = store.getBotState(event.bot_id);
  const umId = bs.activeStreamMessageId || bs.lastStreamUserMsgId || event.turn_id;
  store.upsertToolCall(event.bot_id, umId, {
    messageId: umId,
    turnId: event.turn_id,
    name: event.tool_name,
    callId: event.call_id,
    iteration: event.iteration,
    result: event.result,
    status: "completed",
    createdAt: new Date(event.ts * 1000).toISOString(),
  });
}

// Reset store between tests
function resetStore() {
  useChatStore.setState({ bots: {} });
}

// ---- Simulate the ChatUI lifecycle for a bot ----
// This mirrors what ChatUI does when user sends a message:
//   1. handleSend clears lastStreamUserMsgId
//   2. chatStream.startStream triggers stream sync effect
//   3. stream sync effect sets activeStreamMessageId + lastStreamUserMsgId
function simulateSend(botId: string, userMessageId: string) {
  const store = useChatStore.getState();
  // Step 1: handleSend clears lastStreamUserMsgId
  store.setLastStreamUserMsgId(botId, null);
  // Step 2-3: stream sync effect sets IDs (happens on next render in real code)
  store.setActiveStreamMessageId(botId, userMessageId);
  store.setLastStreamUserMsgId(botId, userMessageId);
  // Also upsert the user message into the store
  store.upsertMessage(botId, {
    id: userMessageId,
    role: "user",
    content: "test message",
    timestamp: new Date().toISOString(),
  });
}

function makeToolStart(botId: string, turnId: string, callId: string, toolName: string, ts?: number): ToolStartEvent {
  return {
    _type: "tool_event",
    event: "tool_start",
    turn_id: turnId,
    bot_id: botId,
    user_id: "operator",
    tool_name: toolName,
    arguments: {},
    call_id: callId,
    iteration: 1,
    ts: ts ?? Date.now() / 1000,
  };
}

function makeToolEnd(botId: string, turnId: string, callId: string, toolName: string, ts?: number): ToolEndEvent {
  return {
    _type: "tool_event",
    event: "tool_end",
    turn_id: turnId,
    bot_id: botId,
    user_id: "operator",
    tool_name: toolName,
    call_id: callId,
    result: "done",
    iteration: 1,
    ts: ts ?? Date.now() / 1000,
  };
}

// ============================================================
// Tests based on REAL captured data from 2026-03-09
// ============================================================
// Scenario: user sends to vex, switches to byte, sends to byte.
// Backend serializes: ALL vex events arrive first, then ALL byte events.
// Timestamps from real session:
//   vex message: local-user-1773105181639  (ts: 1773105181.639)
//   byte message: local-user-1773105190555 (ts: 1773105190.555)
//   ~9 second gap between sends

const VEX_MSG_ID = "local-user-1773105181639";
const BYTE_MSG_ID = "local-user-1773105190555";
const VEX_TURN = "turn-a5305db024e344e59ec84dc559167dcb";
const BYTE_TURN = "turn-99c1a0d09087438299f54f01a8d8b907";

// Base timestamps (seconds) from real data
const T0 = 1773105181;

test("REAL DATA: serialized multi-bot — vex events arrive, keyed correctly", () => {
  resetStore();

  // User sends to vex, then switches to byte and sends
  simulateSend("vex", VEX_MSG_ID);
  simulateSend("byte", BYTE_MSG_ID);

  // ALL vex events arrive first (backend serialization)
  handleToolStart(makeToolStart("vex", VEX_TURN, "call_0c4e215e", "date", T0 + 1));
  handleToolEnd(makeToolEnd("vex", VEX_TURN, "call_0c4e215e", "date", T0 + 2));
  handleToolStart(makeToolStart("vex", VEX_TURN, "call_83e23f2c", "sleep", T0 + 3));
  handleToolEnd(makeToolEnd("vex", VEX_TURN, "call_83e23f2c", "sleep", T0 + 33));
  handleToolStart(makeToolStart("vex", VEX_TURN, "call_cf7783a8", "sleep", T0 + 34));
  handleToolEnd(makeToolEnd("vex", VEX_TURN, "call_cf7783a8", "sleep", T0 + 64));
  handleToolStart(makeToolStart("vex", VEX_TURN, "call_1739b7b4", "sleep", T0 + 65));
  handleToolEnd(makeToolEnd("vex", VEX_TURN, "call_1739b7b4", "sleep", T0 + 85));

  const vexActivity = useChatStore.getState().getBotState("vex").activityByMessageId[VEX_MSG_ID];
  assert.ok(vexActivity, "vex should have activity keyed by user message ID");
  assert.equal(vexActivity.length, 4, "vex should have 4 tool calls (date + 3 sleeps)");
  assert.ok(vexActivity.every(c => c.status === "completed"), "all vex calls completed");
});

test("REAL DATA: serialized multi-bot — byte events arrive after vex turn_complete", () => {
  resetStore();

  simulateSend("vex", VEX_MSG_ID);
  simulateSend("byte", BYTE_MSG_ID);

  // Vex runs to completion
  handleToolStart(makeToolStart("vex", VEX_TURN, "call_0c4e215e", "date", T0 + 1));
  handleToolEnd(makeToolEnd("vex", VEX_TURN, "call_0c4e215e", "date", T0 + 2));
  handleToolStart(makeToolStart("vex", VEX_TURN, "call_83e23f2c", "sleep", T0 + 3));
  handleToolEnd(makeToolEnd("vex", VEX_TURN, "call_83e23f2c", "sleep", T0 + 33));
  handleToolStart(makeToolStart("vex", VEX_TURN, "call_cf7783a8", "sleep", T0 + 34));
  handleToolEnd(makeToolEnd("vex", VEX_TURN, "call_cf7783a8", "sleep", T0 + 64));
  handleToolStart(makeToolStart("vex", VEX_TURN, "call_1739b7b4", "sleep", T0 + 65));
  handleToolEnd(makeToolEnd("vex", VEX_TURN, "call_1739b7b4", "sleep", T0 + 85));
  // vex turn_complete (just clears state, doesn't affect store directly)

  // NOW byte events arrive — CRITICAL: first event is tool_end with NO prior tool_start
  // (the tool_start was emitted during vex's processing but lost/delayed by SSE)
  handleToolEnd(makeToolEnd("byte", BYTE_TURN, "call_b08177f7", "start=$(date", T0 + 86));

  // Subsequent byte events are normal start/end pairs
  handleToolStart(makeToolStart("byte", BYTE_TURN, "call_xxx1", "start=$(date", T0 + 87));
  handleToolStart(makeToolStart("byte", BYTE_TURN, "call_xxx2", "start=$(cat", T0 + 88));
  handleToolEnd(makeToolEnd("byte", BYTE_TURN, "call_efb6b8e9", "start=$(cat", T0 + 89));
  handleToolStart(makeToolStart("byte", BYTE_TURN, "call_xxx3", "start=$(cat", T0 + 90));
  handleToolEnd(makeToolEnd("byte", BYTE_TURN, "call_41332cd9", "start=$(cat", T0 + 91));
  handleToolStart(makeToolStart("byte", BYTE_TURN, "call_xxx4", "start=$(cat", T0 + 92));
  handleToolEnd(makeToolEnd("byte", BYTE_TURN, "call_231b0f1a", "start=$(cat", T0 + 93));

  const byteActivity = useChatStore.getState().getBotState("byte").activityByMessageId[BYTE_MSG_ID];
  assert.ok(byteActivity, "byte MUST have activity keyed by user message ID");
  assert.ok(byteActivity.length > 0, `byte should have tool calls, got ${byteActivity?.length}`);

  // Verify byte activity doesn't bleed into vex
  const vexActivity = useChatStore.getState().getBotState("vex").activityByMessageId[VEX_MSG_ID];
  assert.equal(vexActivity.length, 4, "vex still has exactly 4 calls");
});

test("REAL DATA: orphaned tool_end (no tool_start) keyed correctly for byte", () => {
  resetStore();

  simulateSend("byte", BYTE_MSG_ID);

  // First event is a tool_end with no prior tool_start (the real bug from captured data)
  handleToolEnd(makeToolEnd("byte", BYTE_TURN, "call_b08177f7", "start=$(date", T0 + 86));

  const activity = useChatStore.getState().getBotState("byte").activityByMessageId[BYTE_MSG_ID];
  assert.ok(activity, "orphaned tool_end should be keyed under byte's user message ID");
  assert.equal(activity.length, 1);
  assert.equal(activity[0].status, "completed", "orphaned tool_end creates a completed entry");
  assert.equal(activity[0].callId, "call_b08177f7");
});

test("REAL DATA: byte activity visible to UI (activity lookup by message.id)", () => {
  resetStore();

  simulateSend("vex", VEX_MSG_ID);
  simulateSend("byte", BYTE_MSG_ID);

  // Full vex cycle
  handleToolStart(makeToolStart("vex", VEX_TURN, "call_0c4e215e", "date", T0 + 1));
  handleToolEnd(makeToolEnd("vex", VEX_TURN, "call_0c4e215e", "date", T0 + 2));

  // Full byte cycle (after vex events)
  handleToolEnd(makeToolEnd("byte", BYTE_TURN, "call_b08177f7", "start=$(date", T0 + 86));
  handleToolStart(makeToolStart("byte", BYTE_TURN, "call_xxx1", "start=$(cat", T0 + 87));
  handleToolEnd(makeToolEnd("byte", BYTE_TURN, "call_efb6b8e9", "start=$(cat", T0 + 88));

  // Simulate what ChatUI does: look up activity by message.id
  const byteState = useChatStore.getState().getBotState("byte");
  const byteMessages = byteState.messages;
  const userMessage = byteMessages.find(m => m.role === "user");
  assert.ok(userMessage, "byte should have a user message");
  assert.equal(userMessage.id, BYTE_MSG_ID);

  const uiActivity = byteState.activityByMessageId[userMessage.id!];
  assert.ok(uiActivity, "UI must find activity by message.id lookup");
  assert.ok(uiActivity.length > 0, "UI activity must not be empty");
});

test("REAL DATA: activeStreamMessageId cleared after turn doesn't break next session", () => {
  resetStore();

  simulateSend("byte", BYTE_MSG_ID);

  // Simulate stream completion (ChatUI sync effect clears activeStreamMessageId)
  useChatStore.getState().setActiveStreamMessageId("byte", null);

  // Events arrive AFTER stream is cleared (lastStreamUserMsgId still set)
  handleToolStart(makeToolStart("byte", BYTE_TURN, "call_xxx1", "start=$(cat", T0 + 87));

  const activity = useChatStore.getState().getBotState("byte").activityByMessageId[BYTE_MSG_ID];
  assert.ok(activity, "events should fall back to lastStreamUserMsgId when activeStreamMessageId is null");
  assert.equal(activity.length, 1);
});

test("REAL DATA: both bots fully complete — all activity accessible", () => {
  resetStore();

  simulateSend("vex", VEX_MSG_ID);
  simulateSend("byte", BYTE_MSG_ID);

  // === Vex full cycle ===
  handleToolStart(makeToolStart("vex", VEX_TURN, "call_0c4e215e", "date", T0 + 1));
  handleToolEnd(makeToolEnd("vex", VEX_TURN, "call_0c4e215e", "date", T0 + 2));
  handleToolStart(makeToolStart("vex", VEX_TURN, "call_83e23f2c", "sleep", T0 + 3));
  handleToolEnd(makeToolEnd("vex", VEX_TURN, "call_83e23f2c", "sleep", T0 + 33));
  handleToolStart(makeToolStart("vex", VEX_TURN, "call_cf7783a8", "sleep", T0 + 34));
  handleToolEnd(makeToolEnd("vex", VEX_TURN, "call_cf7783a8", "sleep", T0 + 64));
  handleToolStart(makeToolStart("vex", VEX_TURN, "call_1739b7b4", "sleep", T0 + 65));
  handleToolEnd(makeToolEnd("vex", VEX_TURN, "call_1739b7b4", "sleep", T0 + 85));

  // Simulate vex stream completion
  useChatStore.getState().setActiveStreamMessageId("vex", null);

  // === Byte full cycle (serialized — arrives after vex) ===
  handleToolEnd(makeToolEnd("byte", BYTE_TURN, "call_b08177f7", "start=$(date", T0 + 86));
  handleToolStart(makeToolStart("byte", BYTE_TURN, "call_date2", "start=$(date", T0 + 87));
  handleToolStart(makeToolStart("byte", BYTE_TURN, "call_cat1", "start=$(cat", T0 + 88));
  handleToolEnd(makeToolEnd("byte", BYTE_TURN, "call_efb6b8e9", "start=$(cat", T0 + 89));
  handleToolStart(makeToolStart("byte", BYTE_TURN, "call_cat2", "start=$(cat", T0 + 90));
  handleToolEnd(makeToolEnd("byte", BYTE_TURN, "call_41332cd9", "start=$(cat", T0 + 91));
  handleToolStart(makeToolStart("byte", BYTE_TURN, "call_cat3", "start=$(cat", T0 + 92));
  handleToolEnd(makeToolEnd("byte", BYTE_TURN, "call_231b0f1a", "start=$(cat", T0 + 93));

  // Simulate byte stream completion
  useChatStore.getState().setActiveStreamMessageId("byte", null);

  // Verify both bots have complete activity
  const vex = useChatStore.getState().getBotState("vex");
  const byte = useChatStore.getState().getBotState("byte");

  const vexAct = vex.activityByMessageId[VEX_MSG_ID];
  const byteAct = byte.activityByMessageId[BYTE_MSG_ID];

  assert.ok(vexAct, "vex has activity");
  assert.equal(vexAct.length, 4, "vex: 4 tools (date + 3 sleeps)");
  assert.ok(vexAct.every(c => c.status === "completed"), "vex: all completed");

  assert.ok(byteAct, "byte has activity");
  assert.ok(byteAct.length >= 4, `byte: should have 4+ tools, got ${byteAct.length}`);

  // No cross-contamination
  for (const call of vexAct) {
    assert.ok(!call.turnId.includes(BYTE_TURN), "vex activity must not have byte's turn_id");
  }
  for (const call of byteAct) {
    assert.ok(!call.turnId.includes(VEX_TURN), "byte activity must not have vex's turn_id");
  }
});
