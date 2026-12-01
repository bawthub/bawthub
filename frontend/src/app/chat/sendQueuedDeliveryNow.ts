import { notify } from "../notifications";

/** TASK-1749: force the user's own system-held message past the hold. Only
 * the click is acknowledged here; the delivery lifecycle (SSE) retires the row. */
export async function sendQueuedDeliveryNow(deliveryId: string): Promise<boolean> {
  try {
    const response = await fetch("/api/chat/delivery/send-now", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deliveryId }),
    });
    if (!response.ok) {
      const detail = (await response.json().catch(() => null)) as { detail?: string } | null;
      if (detail?.detail === "not_held") return true; // the hold already lifted; it sends on its own
      throw new Error(detail?.detail ?? `HTTP ${response.status}`);
    }
    return true;
  } catch (error) {
    notify.warning(`Could not send now: ${error instanceof Error ? error.message : String(error)}`, {
      source: "Chat",
    });
    return false;
  }
}
