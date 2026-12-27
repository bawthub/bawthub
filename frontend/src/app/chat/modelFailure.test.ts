import assert from "node:assert/strict";
import test from "node:test";

import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { detectModelFailure, isModelFailureReason } from "./modelFailure";
import type { InterBotDeliveryEvent } from "./unifiedEventTypes";
import { handleInterBotDelivery } from "./unifiedInterBotDeliveryHandler";

const MESSAGE = "Sample's model (Ollama at http://models.example:11434) isn't answering. Start Ollama, or pick another model, then send your message again.";

test("every model failure line offers the picker, also after a partial reply", () => {
  for (const title of ["Model not answering", "Model too slow", "Model temporarily unavailable", "Model out of room"]) {
    assert.equal(detectModelFailure(`⚠️ **${title}** — ${MESSAGE}`), true);
    assert.equal(detectModelFailure(`Half a reply.\n\n⚠️ **${title}** — ${MESSAGE}`), true);
  }
});

test("other failures and prose about them do not", () => {
  assert.equal(detectModelFailure("⚠️ **Turn failed** — some tool broke"), false);
  assert.equal(detectModelFailure("It now says ⚠️ **Model not answering** — in chat."), false);
  assert.equal(detectModelFailure(null), false);
});

test("a delivery reason that names the model needs no wrapper", () => {
  assert.equal(isModelFailureReason(MESSAGE), true);
  assert.equal(isModelFailureReason("Sample's model (sample-8b) didn't answer for 10 minutes."), true);
  assert.equal(isModelFailureReason("Sample's model didn't answer. This is usually temporary."), true);
  assert.equal(isModelFailureReason("Bridge unavailable"), false);
  assert.equal(isModelFailureReason(undefined), false);
});

test("the failed-send notice is only that reason", (t) => {
  Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  const failed: InterBotDeliveryEvent = {
    _type: "inter_bot_delivery", delivery_id: "delivery-1", status: "FAILED",
    sender_bot_id: "loopy", target_bot_id: "sample", bot_id: "loopy", user_id: "operator",
    turn_id: "turn-1", attempt_count: 2, reply_mode: "async", session_policy: "continue",
    task_id: null, last_error: MESSAGE, ts: 1,
  };
  for (const [index, ordinary_chat] of [true, false].entries()) {
    useNotificationStore.getState().clear();
    handleInterBotDelivery({ ...failed, delivery_id: `delivery-${index}`, ordinary_chat, user_message_id: "user-1" });
    assert.equal(useNotificationStore.getState().notifications[0].message, MESSAGE);
  }
});
