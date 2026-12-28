import assert from "node:assert/strict";
import test from "node:test";
import { senderName } from "@/lib/bots/senderName";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { handleInterBotDelivery } from "./unifiedInterBotDeliveryHandler";

test("a message from a reminder or the app names its sender in words (TASK-4327)", () => {
  for (const [sender, name] of [["scheduler:658c2242a68d916bb7", "Scheduled"], ["loopy", "loopy"]]) {
    handleInterBotDelivery({ _type: "inter_bot_delivery", delivery_id: `delivery-${name}`, status: "QUEUED",
      sender_bot_id: sender, target_bot_id: "snark", bot_id: "snark", user_id: "operator",
      attempt_count: 1, reply_mode: "async", ts: 1 });
    const notice = useNotificationStore.getState().history.at(-1)!;
    assert.equal(notice.title, `${name} → snark · Queued`);
  }
  // The app's own messages have no pill (TASK-4542), but other places name them.
  assert.equal(senderName("system"), "System");
});
