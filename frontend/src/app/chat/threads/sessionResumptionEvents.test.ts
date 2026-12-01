import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { useChatStore } from "../useChatStore";
import { dispatchUnifiedEvent } from "../useUnifiedEventStream";
import { normalizeHistoryPayload } from "../history/normalize";
import { setCurrentDisplayedThread } from "./currentDisplayedThread";
import { handleSessionResumed } from "./sessionResumptionEvents";

const bot = "resumption-fixture";
const receipt = {
  turn_id: "accepted-turn", session_id: "earlier-a", previous_session_id: "recent-b",
  accepted_at: 1793550000, session_started_at: 1793000000, title: "Earlier investigation",
};
const event = { _type: "session_resumed", bot_id: bot, user_id: "fixture", session_id: receipt.session_id,
  turn_id: receipt.turn_id, trigger_message_id: "canonical-prompt", session_resumption: receipt, ts: receipt.accepted_at };
const row = () => useChatStore.getState().getBotState(bot).messages[0];
const dispatch = (overrides = {}) => dispatchUnifiedEvent(JSON.stringify({ ...event, ...overrides }), "fixture");
beforeEach(() => {
  useChatStore.setState(useChatStore.getInitialState());
  setCurrentDisplayedThread(bot, null);
  useChatStore.getState().setMessages(bot, [{ id: "canonical-prompt", role: "user", content: "Continue", timestamp: 100, clientKey: "stable-key" }]);
});

test("real SSE dispatcher annotates the exact accepted prompt and replay is a no-op", () => {
  const initial = row();
  dispatch();
  assert.equal(row().sessionResumption?.turnId, receipt.turn_id);
  assert.equal(row().clientKey, "stable-key");
  assert.equal(row().timestamp, initial.timestamp);
  const accepted = row();
  dispatch();
  assert.equal(row(), accepted);
  assert.equal(useChatStore.getState().getBotState(bot).messages.length, 1);
});

test("selection and preacceptance turn_start do not add a boundary", () => {
  setCurrentDisplayedThread(bot, receipt.session_id);
  dispatchUnifiedEvent(JSON.stringify({ ...event, _type: "turn_start", role: "user", content: "Continue", session_resumption: undefined }));
  assert.equal(row().sessionResumption, undefined);
});

test("actual destination, not the viewed historical thread, governs projection", () => {
  setCurrentDisplayedThread(bot, "other-viewed-thread");
  dispatch();
  assert.equal(row().sessionResumption, undefined);
  setCurrentDisplayedThread(bot, receipt.session_id);
  dispatch();
  assert.equal(row().sessionResumption?.sessionId, receipt.session_id);
});

test("late accepted receipt after failed/completed inference stays visible without restarting the turn", () => {
  useChatStore.setState({ turnCompletions: { [`${bot}:${receipt.turn_id}`]: {
    botId: bot, turnId: receipt.turn_id, userId: "fixture", status: "error", ts: 200, receivedAt: 200000,
  } } });
  dispatch();
  assert.ok(row().sessionResumption);
  assert.deepEqual(useChatStore.getState().activeTurnsByBot, {});
});

test("malformed envelopes, assistant anchors and HTTP stream mismatches cannot label another prompt", () => {
  for (const overrides of [{ session_id: "wrong" }, { turn_id: "wrong" }, { trigger_message_id: "wrong" }, { session_resumption: null }]) {
    dispatch(overrides);
    assert.equal(row().sessionResumption, undefined);
  }
  const http = { ...event, _type: undefined, object: "chat.completion.session_resumed" };
  assert.equal(handleSessionResumed(http, { botId: "wrong", userMessageId: event.trigger_message_id }), false);
  assert.equal(handleSessionResumed(http, { botId: bot, userMessageId: "wrong" }), false);
  assert.equal(handleSessionResumed(http, { botId: bot, userMessageId: event.trigger_message_id }), true);
  useChatStore.getState().setMessages(bot, [{ id: event.trigger_message_id, role: "assistant", content: "Reply" }]);
  dispatch();
  assert.equal(row().sessionResumption, undefined);
});

test("unloaded prompt is not fabricated, and its later authoritative history recovers the marker", () => {
  useChatStore.getState().setMessages(bot, []);
  dispatch();
  assert.equal(useChatStore.getState().getBotState(bot).messages.length, 0);
  useChatStore.getState().setMessages(bot, normalizeHistoryPayload([{ id: event.trigger_message_id, role: "user", content: "Continue", session_resumption: receipt }]).messages);
  assert.equal(row().sessionResumption?.turnId, receipt.turn_id);
});
