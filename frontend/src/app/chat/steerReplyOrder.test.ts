import assert from "node:assert/strict";
import test from "node:test";

import { commitServerOriginatedTurn } from "./commitServerOriginatedTurn";
import { normalizeHistoryPayload } from "./history/normalize";
import { projectInterruptTimeline } from "./interruptTimeline";
import { setCurrentDisplayedThread } from "./threads/currentDisplayedThread";
import { reorderCommittedReplyAfterSteer, replyTimestampAfterSteers } from "./turns/steerReplyOrder";
import type { TurnCompleteEvent } from "./unifiedEventTypes";
import { useChatStore } from "./useChatStore";
import { dispatchUnifiedEvent } from "./useUnifiedEventStream";

// TASK-2146: a turn longer than the capped unified stream leaves an inter-bot
// steer with no text position, so it stays a top-level row. History stores the
// reply at completion, so a reload shows the steer above the reply. Live must
// show the same order instead of stamping the reply next to its prompt.
const bot = "test-steer-reply-order";
const session = "thread-steer-reply-order";
const senderAuthor = { entity_type: "bot", entity_id: "sender", display_name: "Sender", status: "canonical" };
const trigger = { id: "trigger", role: "user", content: "Long job", timestamp: 1000 };
const steer = { id: "bot-steer", role: "user", content: "Message from bot 'sender': review", timestamp: 2600,
  author: senderAuthor };
const reply = { id: "reply", role: "assistant", content: "Done.", timestamp: 3221, reply_to_message_id: "trigger" };

function visible(messages: Parameters<typeof projectInterruptTimeline>[0]): string[] {
  return projectInterruptTimeline(messages).visibleMessages.map(m => m.id ?? "");
}

const reloadOrder = () => visible(normalizeHistoryPayload({ messages: [trigger, steer, reply] }).messages);

function startTurn(turnId = "turn-long") {
  useChatStore.setState(useChatStore.getInitialState());
  setCurrentDisplayedThread(bot, session);
  const store = useChatStore.getState();
  store.setMessages(bot, normalizeHistoryPayload({ messages: [trigger] }).messages);
  store.addActiveTurn(bot, turnId);
  store.setTurnMessageMapping(bot, turnId, "trigger");
  return store;
}

function sendSteer(turnId = "turn-long") {
  // No anchor: the server found no text position for this turn.
  dispatchUnifiedEvent(JSON.stringify({
    _type: "steer_message", bot_id: bot, user_id: "owner", turn_id: turnId, message_id: steer.id,
    session_id: session, content: steer.content, author: steer.author,
    interrupt_source_message_id: null, interrupt_content_offset: null, ts: steer.timestamp,
  }), "owner");
}

function completeTurn() {
  const event = { _type: "turn_complete", turn_id: "turn-long", assistant_message_id: "reply", bot_id: bot,
    user_id: "owner", session_id: session, status: "completed", response_text: "Done.", ts: reply.timestamp };
  commitServerOriginatedTurn(event as TurnCompleteEvent, "trigger");
}

test("reload: an unanchored steer sorts above the reply", () => {
  assert.deepEqual(reloadOrder(), ["trigger", "bot-steer", "reply"]);
});

test("live: the committed reply sorts below an unanchored steer, as on reload", () => {
  startTurn();
  sendSteer();
  completeTurn();
  assert.deepEqual(visible(useChatStore.getState().getBotState(bot).messages), reloadOrder());
});

test("live: a steer that lands after the reply commit moves the reply below it", () => {
  startTurn();
  completeTurn();
  sendSteer();
  assert.deepEqual(visible(useChatStore.getState().getBotState(bot).messages), reloadOrder());
});

test("live: an HTTP-stream reply committed next to its prompt is reordered after the steer", () => {
  const store = startTurn();
  sendSteer();
  // useChatStreamSync's commit: prompt + 1ms, then the reorder for its turn.
  store.upsertMessage(bot, { id: "assistant-1", role: "assistant", content: "Done.",
    timestamp: new Date(1000 * 1000 + 1).toISOString(), replyToMessageId: "trigger" });
  reorderCommittedReplyAfterSteer(bot, "turn-long");
  const messages = useChatStore.getState().getBotState(bot).messages;
  assert.deepEqual(visible(messages), ["trigger", "bot-steer", "assistant-1"]);
  assert.equal(typeof messages[2].timestamp, "string", "keeps the ISO representation");
});

test("TASK-4833: a second steer never moves Narrator's line about the first", () => {
  const store = startTurn();
  store.upsertMessage(bot, { id: "steer-1", role: "user", content: "Wait", timestamp: 2000, steerTurnId: "turn-long",
    interruptSourceMessageId: "trigger", interruptContentOffset: 5 });
  // Cut off by the next steer, and saved just before the prompt it tells.
  store.upsertMessage(bot, { id: "lv-own-2", role: "assistant", content: "They're explaining", timestamp: 1999.9, tellsMessageId: "steer-1" });
  sendSteer();
  store.upsertMessage(bot, { id: "lv-own-3", role: "assistant", content: "They heard you.", timestamp: 2599.9, tellsMessageId: steer.id });
  const messages = useChatStore.getState().getBotState(bot).messages;
  assert.deepEqual(messages.map((m) => m.id), ["trigger", "lv-own-2", "steer-1", "lv-own-3", "bot-steer"]);
  assert.equal(messages[1].timestamp, 1999.9);
});

test("a steer into another turn leaves this reply next to its prompt", () => {
  startTurn();
  useChatStore.getState().setTurnMessageMapping(bot, "other-turn", "other-trigger");
  sendSteer("other-turn");
  completeTurn();
  assert.deepEqual(visible(useChatStore.getState().getBotState(bot).messages), ["trigger", "reply", "bot-steer"]);
});

test("a reply already after the turn's steers keeps its timestamp", () => {
  const messages = [{ id: "s", role: "user" as const, content: "x", timestamp: 2600, steerTurnId: "t" }];
  assert.equal(replyTimestampAfterSteers(messages, "t", 3221), 3221);
  assert.equal(replyTimestampAfterSteers(messages, "t", 1000), 2600.001);
  assert.equal(replyTimestampAfterSteers(messages, null, 1000), 1000);
});

// TASK-3436: Stop swept the steer before its turn read it, and llm-bawt re-ran
// it as its own turn. The stopped turn stays directly under its prompt, above
// the swept message and that message's own reply, as history shows on reload.
function sweepSteer() {
  dispatchUnifiedEvent(JSON.stringify({
    _type: "steer_lifecycle", bot_id: bot, user_id: "owner", message_id: steer.id,
    state: "cancelled", proof: "stop_sweep",
  }), "owner");
}

function rerunReply() {
  useChatStore.getState().upsertMessage(bot, { id: "rerun-reply", role: "assistant", content: "Re-run.",
    timestamp: steer.timestamp, replyToMessageId: steer.id });
}

test("live: a stop-swept steer drops below the stopped turn (sweep after the stop commits)", () => {
  startTurn();
  sendSteer();
  completeTurn();
  sweepSteer();
  rerunReply();
  const messages = useChatStore.getState().getBotState(bot).messages;
  assert.deepEqual(visible(messages), ["trigger", "reply", "bot-steer", "rerun-reply"]);
  assert.equal(messages.find(m => m.id === steer.id)?.steerTurnId, undefined);
});

test("live: a stop-swept steer drops below the stopped turn (sweep before the stop commits)", () => {
  startTurn();
  sendSteer();
  sweepSteer();
  completeTurn();
  rerunReply();
  assert.deepEqual(visible(useChatStore.getState().getBotState(bot).messages), ["trigger", "reply", "bot-steer", "rerun-reply"]);
});

test("live: the sweep finds the stopped reply after the turn map is cleared", () => {
  const store = startTurn();
  sendSteer();
  completeTurn();
  store.setTurnMessageMapping(bot, "turn-long", undefined as unknown as string);
  sweepSteer();
  assert.deepEqual(visible(useChatStore.getState().getBotState(bot).messages), ["trigger", "reply", "bot-steer"]);
});
