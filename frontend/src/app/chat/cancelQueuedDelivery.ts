import { apiError } from "@/lib/apiClient";
import { notify } from "@/lib/notifications/notify";
import { useOrdinaryQueuedDeliveries } from "./turns/ordinaryQueuedDeliveries";
import { parseTakenBack, type TakeBackOutcome, type TakenBack } from "./cancelQueuedSteer";

/** Ask the server to cancel exactly this durable delivery, and say what it
 * answered: a 409 names the state it was already in. */
export async function requestDeliveryCancel(deliveryId: string): Promise<{ outcome: TakeBackOutcome; detail: string; taken?: TakenBack }> {
  const url = `/api/chat/proxy/v1/inter-bot-deliveries/${encodeURIComponent(deliveryId)}`;
  try {
    const response = await fetch(`${url}/cancel`, { method: "POST" });
    // The server also publishes the authoritative CANCELLED lifecycle.
    if (response.ok) return { outcome: "cancelled", detail: "", taken: parseTakenBack(await response.json()) };
    const detail = (await apiError(response)).message;
    if (response.status !== 409 || detail.includes("FAILED")) return { outcome: "uncertain", detail };
    // It left the queue: cancelled before (a repeat), or on its way to the bot.
    if (!detail.includes("CANCELLED")) return { outcome: "started", detail };
    const row = await fetch(url, { cache: "no-store" });
    // Without its words an edit could drop some, so that is worth another try.
    if (!row.ok) return { outcome: "uncertain", detail: (await apiError(row)).message };
    return { outcome: "cancelled", detail, taken: parseTakenBack(await row.json()) };
  } catch (error) {
    return { outcome: "uncertain", detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Cancel only the exact durable delivery. A 409 means it already started;
 * never claim success from the click before the server confirms cancellation. */
export async function cancelQueuedDelivery(deliveryId: string): Promise<boolean> {
  const { outcome, detail } = await requestDeliveryCancel(deliveryId);
  if (outcome === "cancelled") return true;
  notify.warning(`Could not cancel queued delivery: ${detail}`, { source: "Chat" });
  return false;
}

/** Cancel a waiting message from its row. A successful request is not a
 * cancellation receipt: the row goes with the server's event. */
export async function cancelQueuedMessage(messageId: string, deliveryId: string): Promise<void> {
  useOrdinaryQueuedDeliveries.getState().cancelling(messageId, deliveryId);
  if (!await cancelQueuedDelivery(deliveryId)) useOrdinaryQueuedDeliveries.getState().retryCancel(messageId, deliveryId);
}
