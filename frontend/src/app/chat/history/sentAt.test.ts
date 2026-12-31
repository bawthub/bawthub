import assert from "node:assert/strict";
import test from "node:test";

import { handleTurnStart } from "../commitServerOriginatedTurn";
import type { TurnStartEvent } from "../unifiedEventTypes";
import { handleSteerMessage } from "../unifiedSteerMessageHandler";
import { useChatStore } from "../useChatStore";
import { deduplicateMessages } from "./messageMerge";
import { normalizeHistoryPayload } from "./normalize";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

const bot_id = "sent-at-fixture";
const rows = () => useChatStore.getState().getBotState(bot_id).messages;

// TASK-4807: a message that waited shows when it was said, wherever it is placed.

test("a reloaded message keeps the time it was said", () => {
  const { messages } = normalizeHistoryPayload({
    messages: [
      { id: "waited", role: "user", content: "hi", timestamp: 200, sent_at: 100.5 },
      { id: "plain", role: "user", content: "yo", timestamp: 300, sent_at: null },
    ],
  });
  assert.deepEqual(messages.map((m) => [m.id, m.sentAt]), [["waited", 100.5], ["plain", undefined]]);
});

test("merging a live row with its saved one keeps the time from either", () => {
  const live = { id: "m", role: "user" as const, content: "hi", timestamp: 200 };
  for (const pair of [[live, { ...live, sentAt: 100 }], [{ ...live, sentAt: 100 }, live]]) {
    assert.equal(deduplicateMessages(pair)[0].sentAt, 100);
  }
});

test("a turn starting or taking the message in brings the time to every open device", () => {
  useChatStore.setState({ bots: {}, turnCompletions: {}, activeTurnsByBot: {} });
  handleTurnStart({
    _type: "turn_start", bot_id, turn_id: "t1", user_id: "operator", trigger_message_id: "first",
    assistant_message_id: "t1-reply", role: "user", content: "first", ts: 200, sent_at: 150,
  } as TurnStartEvent);
  handleSteerMessage({
    _type: "steer_message", bot_id, user_id: "operator", turn_id: "t1", message_id: "second", session_id: null,
    content: "second", author: { entity_type: "user", entity_id: "operator", display_name: "Sam", status: "canonical" },
    ts: 210, sent_at: 160,
  } as never);
  assert.deepEqual(rows().filter((m) => m.role === "user").map((m) => [m.id, m.timestamp, m.sentAt]),
    [["first", 200, 150], ["second", 210, 160]]);
});
