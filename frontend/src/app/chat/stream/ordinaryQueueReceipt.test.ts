import assert from "node:assert/strict";
import test from "node:test";
import { parseOrdinaryQueueReceipt, releaseQueuedRequestPointers } from "./ordinaryQueueReceipt";
import { useChatStore } from "../useChatStore";

const queued = {
  object: "chat.completion.queued" as const,
  turn_id: "turn-queued", user_message_id: "queued-user",
  assistant_message_id: "queued-assistant", delivery_id: "delivery-queued",
};
function reset() {
  useChatStore.setState({ bots: {}, activeTurnsByBot: {}, turnCompletions: {} });
}

test("a typed queued receipt needs exact durable identities", () => {
  assert.deepEqual(parseOrdinaryQueueReceipt(queued), queued);
  assert.equal(parseOrdinaryQueueReceipt({ object: "chat.completion.chunk" }), null);
  assert.throws(() => parseOrdinaryQueueReceipt({ ...queued, delivery_id: undefined }), /delivery ID/);
  assert.throws(() => parseOrdinaryQueueReceipt({ ...queued, assistant_message_id: "" }), /acknowledgement/);
});

test("a queued request restores its executing predecessor, not the queued pointer", () => {
  reset();
  const store = useChatStore.getState();
  store.setTurnMessageMapping("bot", "turn-running", "running-user");
  store.addActiveTurn("bot", "turn-running");
  store.setActiveStreamMessageId("bot", "queued-user");
  store.setLastStreamUserMsgId("bot", "queued-user");
  releaseQueuedRequestPointers("bot", queued);
  const bot = useChatStore.getState().getBotState("bot");
  assert.equal(bot.activeStreamMessageId, "running-user");
  assert.equal(bot.lastStreamUserMsgId, "running-user");
});

test("an SSE-lagged original local stream keeps its reply pointer", () => {
  reset();
  const store = useChatStore.getState();
  store.setActiveStreamMessageId("bot", "running-user");
  store.setLastStreamUserMsgId("bot", "queued-user");
  releaseQueuedRequestPointers("bot", queued);
  const bot = useChatStore.getState().getBotState("bot");
  assert.equal(bot.activeStreamMessageId, "running-user");
  assert.equal(bot.lastStreamUserMsgId, "running-user");
});

test("a late ACK never replaces newer pointers or the queued turn's own start", () => {
  reset();
  const store = useChatStore.getState();
  store.setTurnMessageMapping("bot", "turn-running", "running-user");
  store.addActiveTurn("bot", "turn-running");
  store.setActiveStreamMessageId("bot", "newer-user");
  store.setLastStreamUserMsgId("bot", "newer-user");
  releaseQueuedRequestPointers("bot", queued);
  assert.equal(useChatStore.getState().getBotState("bot").activeStreamMessageId, "newer-user");
  store.setTurnMessageMapping("bot", queued.turn_id, queued.user_message_id);
  store.addActiveTurn("bot", queued.turn_id);
  store.setActiveStreamMessageId("bot", queued.user_message_id);
  store.setLastStreamUserMsgId("bot", queued.user_message_id);
  releaseQueuedRequestPointers("bot", queued);
  assert.equal(useChatStore.getState().getBotState("bot").activeStreamMessageId, queued.user_message_id);
});
