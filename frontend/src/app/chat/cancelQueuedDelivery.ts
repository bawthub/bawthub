import { notify } from "../notifications";

/** Cancel only the exact durable delivery. A 409 means it already started;
 * never claim success from the click before the server confirms cancellation. */
export async function cancelQueuedDelivery(deliveryId: string): Promise<boolean> {
  try {
    const response = await fetch(`/api/chat/proxy/v1/inter-bot-deliveries/${encodeURIComponent(deliveryId)}/cancel`, {
      method: "POST",
    });
    if (!response.ok) {
      const detail = (await response.json().catch(() => null)) as { detail?: string } | null;
      throw new Error(detail?.detail ?? `HTTP ${response.status}`);
    }
    // The server publishes the authoritative CANCELLED lifecycle.
    return true;
  } catch (error) {
    notify.warning(`Could not cancel queued delivery: ${error instanceof Error ? error.message : String(error)}`, {
      source: "Chat",
    });
    return false;
  }
}
