/** TASK-4468: FAILED is "not delivered" only when the bot never got the message. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { useOrdinaryQueuedDeliveries } from "./turns/ordinaryQueuedDeliveries";
import { handleInterBotDelivery, resetInterBotDeliveryTracking } from "./unifiedInterBotDeliveryHandler";
import type { InterBotDeliveryEvent } from "./unifiedEventTypes";

function event(status: InterBotDeliveryEvent["status"], extra: Partial<InterBotDeliveryEvent> = {}): InterBotDeliveryEvent {
  return {
    _type: "inter_bot_delivery", delivery_id: "delivery-1", status, sender_bot_id: "loopy", target_bot_id: "snark",
    bot_id: "loopy", user_id: "operator", attempt_count: 1, reply_mode: "async", session_policy: "continue", ts: 1, ...extra,
  };
}

const own = { ordinary_chat: true, user_message_id: "user-1" };
const bubble = () => useOrdinaryQueuedDeliveries.getState().messages["user-1"];
const notice = () => useNotificationStore.getState().notifications[0];

beforeEach(() => {
  useNotificationStore.getState().clear();
  useOrdinaryQueuedDeliveries.setState({ messages: {} });
  resetInterBotDeliveryTracking();
});

test("a turn that broke after the bot had the message leaves its bubble as a reload shows it", () => {
  handleInterBotDelivery(event("QUEUED", own));
  assert.equal(bubble()?.state, "queued");
  handleInterBotDelivery(event("FAILED", { ...own, failed_after_start: true, last_error: "No messages for 20s" }));
  assert.equal(bubble(), undefined);
  assert.match(notice().message, /^snark got the message, but its turn failed; .*Reason: No messages for 20s$/);
});

test("a message that never arrived still says so on its bubble", () => {
  handleInterBotDelivery(event("FAILED", { ...own, failed_after_start: false, last_error: "setup_error" }));
  assert.equal(bubble()?.state, "failed");
  assert.match(notice().message, /^Message delivery to snark failed/);
});

test("a bot's message follows the same rule", () => {
  handleInterBotDelivery(event("FAILED", { failed_after_start: true, last_error: "aborted" }));
  assert.match(notice().message, /^snark got the message, but its turn failed/);
  assert.equal(notice().relay?.failedAfterStart, true);
});
