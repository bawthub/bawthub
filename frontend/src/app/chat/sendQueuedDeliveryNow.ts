import { notify } from "../notifications";

// TASK-3718: plain words for a running turn that can't take this message.
const SEND_NOW_REFUSAL: Record<string, string> = {
  steer_images_unsupported: "this run can't take images mid-turn; it sends when the turn ends",
  steer_not_possible: "this message has to wait for the turn to end",
  steer_unsupported_transport: "this bot can't take messages mid-turn; it sends when the turn ends",
};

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
      throw new Error(SEND_NOW_REFUSAL[detail?.detail ?? ""] ?? detail?.detail ?? `HTTP ${response.status}`);
    }
    return true;
  } catch (error) {
    notify.warning(`Could not send now: ${error instanceof Error ? error.message : String(error)}`, {
      source: "Chat",
    });
    return false;
  }
}
