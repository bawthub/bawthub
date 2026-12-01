import assert from "node:assert/strict";
import test from "node:test";

import { projectInterruptTimeline } from "./interruptTimeline";
import { setCurrentDisplayedThread } from "./threads/currentDisplayedThread";
import { useChatStore } from "./useChatStore";
import { dispatchUnifiedEvent } from "./useUnifiedEventStream";
import type { SteerMessageEvent } from "./unifiedSteerMessageHandler";

const bot = "test-live-interbot";
const event: SteerMessageEvent = {
  _type: "steer_message", bot_id: bot, user_id: "operator", turn_id: "turn-active",
  message_id: "steer-1", session_id: "thread-target", content: "Message from bot 'sender': ready",
  author: { entity_type: "bot", entity_id: "sender", display_name: "Sender", color: "violet", status: "canonical" },
  interrupt_source_message_id: "trigger", interrupt_content_offset: 12, ts: 123,
};

function reset(session: string | null = "thread-target") {
  useChatStore.setState(useChatStore.getInitialState());
  setCurrentDisplayedThread(bot, session);
  const store = useChatStore.getState();
  store.setMessages(bot, [{ id: "trigger", role: "user", content: "Do work", timestamp: 100 }]);
  store.addActiveTurn(bot, "turn-active");
  store.setTurnMessageMapping(bot, "turn-active", "trigger");
  return store;
}

function dispatch(overrides: Partial<SteerMessageEvent> = {}) {
  dispatchUnifiedEvent(JSON.stringify({ ...event, ...overrides }), "operator");
}

test("real SSE dispatcher inserts bot message inside an active turn immediately", () => {
  const store = reset();
  dispatch(); // No turn_complete or history refresh.
  const state = useChatStore.getState();
  const messages = store.getBotState(bot).messages;
  assert.equal(messages.length, 2);
  assert.equal(messages[1].author?.entityId, "sender");
  const projected = projectInterruptTimeline(messages);
  assert.deepEqual(projected.visibleMessages.map(m => m.id), ["trigger"]);
  assert.equal(projected.interruptsBySourceMessageId.trigger[0].message.id, "steer-1");
  assert.equal(projected.interruptsBySourceMessageId.trigger[0].offset, 12);
  assert.equal(Object.keys(state.turnCompletions).length, 0);
  assert.deepEqual(state.activeTurnsByBot[bot], ["turn-active"]);
});

test("replay and an originating browser's optimistic steer deduplicate by canonical UUID", () => {
  const store = reset();
  store.upsertMessage(bot, { id: "steer-1", role: "user", content: event.content, timestamp: 122,
    interruptSourceMessageId: "trigger", interruptContentOffset: 12 });
  dispatch();
  dispatch();
  assert.equal(store.getBotState(bot).messages.length, 2);
  assert.equal(store.getBotState(bot).messages[1].timestamp, 122);
});

test("wrong-thread delivery never leaks into the displayed conversation", () => {
  const store = reset("other-thread");
  dispatch();
  assert.equal(store.getBotState(bot).messages.length, 1);
});

test("continuous view accepts a thread-bound steer", () => {
  const store = reset(null);
  dispatch();
  assert.equal(store.getBotState(bot).messages.length, 2);
});

test("late event remains visible after completion without reactivating the turn", () => {
  const store = reset();
  useChatStore.setState({ activeTurnsByBot: {}, turnCompletions: {
    [`${bot}:turn-active`]: { turnId: "turn-active", botId: bot, userId: "operator",
      status: "completed", ts: 130, receivedAt: 130_000 },
  } });
  dispatch();
  assert.equal(store.getBotState(bot).messages.length, 2);
  assert.deepEqual(useChatStore.getState().activeTurnsByBot, {});
});

test("persisted anchors remain inline after assistant commit and history merge", () => {
  const store = reset();
  dispatch();
  store.upsertMessage(bot, { id: "assistant", role: "assistant", content: "before reply then after reply",
    replyToMessageId: "trigger", timestamp: 131 });
  // Canonical history reload carries the same UUID and anchor.
  store.upsertMessage(bot, { id: "steer-1", role: "user", content: event.content, timestamp: 123,
    interruptSourceMessageId: "trigger", interruptContentOffset: 12 });
  const projected = projectInterruptTimeline(store.getBotState(bot).messages);
  assert.deepEqual(projected.visibleMessages.map(m => m.id), ["trigger", "assistant"]);
  assert.equal(projected.hostMessageIdByInterruptId["steer-1"], "assistant");
  assert.equal(projected.interruptsBySourceMessageId.trigger.length, 1);
});

test("unavailable anchors stay visible rather than guessing an inline position", () => {
  const store = reset();
  dispatch({ interrupt_source_message_id: null, interrupt_content_offset: null });
  const projected = projectInterruptTimeline(store.getBotState(bot).messages);
  assert.deepEqual(projected.visibleMessages.map(m => m.id), ["trigger", "steer-1"]);
});
