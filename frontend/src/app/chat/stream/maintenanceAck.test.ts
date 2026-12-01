import assert from "node:assert/strict";
import test from "node:test";
import { maintenanceQueuedMessage } from "./maintenanceAck";
import { useChatStore, type Message } from "../useChatStore";
import { useQueuedSteers } from "../turns/queuedSteers";

const bot = "maintenance-fixture";
const id = "7efbf344-ee7d-44cd-852c-4cc9cbe97a61";

test("maintenance ACK preserves UUID/content and clears the compact interrupt anchor", () => {
  const message: Message = {
    id, role: "user", content: "/compact\nPreserve everything  ",
    timestamp: 100, interruptSourceMessageId: "compact-trigger", interruptContentOffset: 20,
  };
  useChatStore.getState().upsertMessage(bot, message);
  useChatStore.getState().upsertMessage(bot, maintenanceQueuedMessage(message));
  const stored = useChatStore.getState().getBotState(bot).messages.filter(m => m.id === id);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].content, message.content);
  assert.equal(stored[0].interruptSourceMessageId, undefined);
  assert.equal(stored[0].interruptContentOffset, undefined);
  assert.equal(message.interruptSourceMessageId, "compact-trigger");
});

test("a successor lifecycle arriving before queued ACK cannot regress or replay it", () => {
  const queue = useQueuedSteers.getState();
  queue.begin(id, { botId: bot, userId: "fixture-user", turnId: "compact-turn" });
  queue.lifecycle({ message_id: id, bot_id: bot, user_id: "fixture-user", state: "started" });
  queue.accepted(id, false, false);
  assert.equal(useQueuedSteers.getState().messages[id].state, "started");
  assert.equal(useQueuedSteers.getState().messages[id].canEscalate, false);
  queue.lifecycle({ message_id: id, bot_id: bot, user_id: "fixture-user", state: "completed" });
  queue.accepted(id, false, false);
  assert.equal(useQueuedSteers.getState().messages[id].state, "completed");
  queue.remove(id);
});
