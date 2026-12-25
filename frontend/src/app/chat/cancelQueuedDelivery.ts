import { notify } from "../notifications";
import type { TakeBackOutcome } from "./cancelQueuedSteer";

/** Ask the server to cancel exactly this durable delivery, and say what it
 * answered: a 409 names the state it was already in. */
export async function requestDeliveryCancel(deliveryId: string): Promise<{ outcome: TakeBackOutcome; detail: string }> {
  try {
    const response = await fetch(`/api/chat/proxy/v1/inter-bot-deliveries/${encodeURIComponent(deliveryId)}/cancel`, {
      method: "POST",
    });
    // The server also publishes the authoritative CANCELLED lifecycle.
    if (response.ok) return { outcome: "cancelled", detail: "" };
    const detail = ((await response.json().catch(() => null)) as { detail?: string } | null)?.detail ?? `HTTP ${response.status}`;
    if (response.status !== 409 || detail.includes("FAILED")) return { outcome: "uncertain", detail };
    // It left the queue: cancelled before (a repeat), or on its way to the bot.
    return { outcome: detail.includes("CANCELLED") ? "cancelled" : "started", detail };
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
