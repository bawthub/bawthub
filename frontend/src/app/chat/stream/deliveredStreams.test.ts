import assert from "node:assert/strict";
import test from "node:test";
import {
  awaitStreamDelivered,
  closeStreamDelivery,
  consumeStreamDelivered,
  openStreamDelivery,
  markStreamDelivered,
  resetDeliveredStreams,
  turnEndNeedsHistory,
} from "./deliveredStreams";
import { retireTerminalStreams } from "./terminalStreamCleanup";
import type { ActiveStream } from "./ChatStreamContext";
import type { TurnCompleteEvent } from "../unifiedEventTypes";
import { useChatStore } from "../useChatStore";

const bot = "delivered-test";

test("a healthy stream-delivered turn ends without a history reload (plain and agent)", () => {
  resetDeliveredStreams();
  markStreamDelivered(bot, "a1", "the whole reply");
  const delivered = consumeStreamDelivered(bot, "a1");
  assert.equal(delivered, true);
  assert.equal(turnEndNeedsHistory({ delivered, failed: false }), false);
});

test("a resumed or dropped turn (no local delivery) still reloads history", () => {
  resetDeliveredStreams();
  assert.equal(consumeStreamDelivered(bot, "a-resumed"), false);
  assert.equal(consumeStreamDelivered(bot, undefined), false);
  assert.equal(turnEndNeedsHistory({ delivered: false, failed: false }), true);
});

test("a failed turn reloads history even when the stream delivered text", () => {
  assert.equal(turnEndNeedsHistory({ delivered: true, failed: true }), true);
});

test("empty replies (queued receipts, refusals) are not a delivery", () => {
  resetDeliveredStreams();
  markStreamDelivered(bot, "a-queued", "   ");
  assert.equal(consumeStreamDelivered(bot, "a-queued"), false);
});

test("a delivery is consumed once and scoped to its bot and assistant reply", () => {
  resetDeliveredStreams();
  markStreamDelivered(bot, "a2", "reply");
  assert.equal(consumeStreamDelivered("other-bot", "a2"), false);
  // A sibling continuation on the same prompt can't vouch for another reply.
  assert.equal(consumeStreamDelivered(bot, "a2-sibling"), false);
  assert.equal(consumeStreamDelivered(bot, "a2"), true);
  assert.equal(consumeStreamDelivered(bot, "a2"), false);
});

function retireFixture(status: ActiveStream["status"], responseText?: string) {
  resetDeliveredStreams();
  Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {}, liveChangedFilesByBot: {} });
  useChatStore.getState().setTurnMessageMapping(bot, "t1", "u1");
  const stream: ActiveStream = {
    botId: bot, userId: "operator", userMessageId: "u1", assistantMessageId: "a1",
    sessionId: "s1", status, content: "streamed pre", reasoning: "",
    reasoningUpdatedAt: 100, reasoningBreakOffsets: [], reasoningSegments: [],
    userMessage: { id: "u1", role: "user", content: "go", timestamp: "2026-09-27T00:00:00Z" },
    assistantMessage: { id: "a1", role: "assistant", content: "streamed pre", timestamp: "2026-09-27T00:00:01Z" },
    pendingActivity: {}, warnings: [], startedAt: 100,
  };
  const event: TurnCompleteEvent = { _type: "turn_complete", bot_id: bot, user_id: "operator",
    turn_id: "t1", assistant_message_id: "a1", session_id: "s1", status: "completed", ts: 200,
    ...(responseText !== undefined ? { response_text: responseText } : {}) };
  retireTerminalStreams(event, { one: stream }, { one: new AbortController() }, {});
}

test("retire with the completion's final text marks that reply delivered", () => {
  retireFixture("streaming", "streamed prefix and the rest");
  assert.equal(consumeStreamDelivered(bot, "a1"), true);
  const row = useChatStore.getState().getBotState(bot).messages.find((m) => m.id === "a1");
  assert.equal(row?.content, "streamed prefix and the rest");
});

test("a lean completion retiring a dropped stream's prefix is not a delivery", () => {
  retireFixture("error");
  assert.equal(consumeStreamDelivered(bot, "a1"), false);
  retireFixture("streaming", "  ");
  assert.equal(consumeStreamDelivered(bot, "a1"), false);
});

test("turn end waits for a still-open stream and counts it only on a protocol-complete mark", async () => {
  resetDeliveredStreams();
  openStreamDelivery(bot, "a-open");
  const pending = awaitStreamDelivered(bot, "a-open", 1000);
  markStreamDelivered(bot, "a-open", "whole reply");
  closeStreamDelivery(bot, "a-open");
  assert.equal(await pending, true);
});

test("an open stream that ends without proof (EOF, error, abort) is not a delivery", async () => {
  resetDeliveredStreams();
  openStreamDelivery(bot, "a-eof");
  const pending = awaitStreamDelivered(bot, "a-eof", 1000);
  closeStreamDelivery(bot, "a-eof");
  assert.equal(await pending, false);
});

test("an open stream that never ends times out to a history reload", async () => {
  resetDeliveredStreams();
  openStreamDelivery(bot, "a-hung");
  assert.equal(await awaitStreamDelivered(bot, "a-hung", 20), false);
});

test("no stream for this reply (resume, other tab) resolves immediately to not delivered", async () => {
  resetDeliveredStreams();
  assert.equal(await awaitStreamDelivered(bot, "a-elsewhere", 10_000), false);
});
