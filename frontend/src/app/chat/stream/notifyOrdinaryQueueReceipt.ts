import { notify } from "@/lib/notifications/notify";
import { useOrdinaryQueuedDeliveries } from "../turns/ordinaryQueuedDeliveries";
import { deliveryLifecycleStatus } from "../unifiedInterBotDeliveryHandler";
import { parseWaitReason } from "../turns/queuedWaitReason";
import type { OrdinaryQueueReceipt } from "./ordinaryQueueReceipt";
import { applyStartingLifecycle } from "../turns/startingQueuedTurns";

/** Ordinary admission is inline under its user message; only failures notify. */
export function notifyOrdinaryQueueReceipt(botId: string, receipt: OrdinaryQueueReceipt): void {
  if (!receipt.delivery_id) {
    const terminal = receipt.status?.toUpperCase();
    if (terminal && terminal !== "OK" && terminal !== "COMPLETED") {
      notify.warning(`The original turn for ${botId} ended (${terminal.toLowerCase()}); check its conversation.`, {
        dedupeKey: `ordinary-turn:${receipt.turn_id}`, source: "Chat",
      });
    }
    return;
  }
  const deliveryId = receipt.delivery_id;
  // The lifecycle can beat the HTTP ACK on the separate SSE wire; never
  // resurrect a queued Cancel control after the delivery has started/ended.
  const lifecycle = deliveryLifecycleStatus(deliveryId);
  if (lifecycle && lifecycle !== "QUEUED") return;
  const status = receipt.status?.toUpperCase();
  // A lifecycle seen first already set the starting marker (returned above).
  applyStartingLifecycle(status ?? "QUEUED", receipt.user_message_id, botId, deliveryId,
    lifecycle ? undefined : parseWaitReason(receipt.wait_reason) ?? undefined, { turnId: receipt.turn_id });
  if (status && status !== "QUEUED") {
    useOrdinaryQueuedDeliveries.getState().retire(receipt.user_message_id, deliveryId);
  }
  if (status === "FAILED") {
    notify.error(`Message delivery to ${botId} failed.`, {
      source: "Chat", dedupeKey: `inter-bot-delivery:${deliveryId}`, replace: true,
      title: `${botId} · Failed`, durationMs: null,
    });
  } else if (!status || status === "QUEUED") {
    // A lifecycle seen first owns the reason; the receipt's is older.
    const reason = lifecycle ? undefined : parseWaitReason(receipt.wait_reason) ?? undefined;
    useOrdinaryQueuedDeliveries.getState().queued(receipt.user_message_id, botId, deliveryId, reason);
  }
}
