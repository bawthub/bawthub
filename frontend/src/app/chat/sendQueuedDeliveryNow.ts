import { apiError } from "@/lib/apiClient";
import { STILL_QUEUED, useSendNowClicks } from "./turns/sendNowClicks";

const REFUSALS: Record<string, string> = {
  steer_images_unsupported: "This reply can't take images. It's still queued.",
  steer_unsupported_transport: "This bot can't take a message while it replies. It's still queued.",
  system_held: "This message is on hold for now. It's still queued.",
};

/** Ask for one queued message to go now: into the running reply (TASK-3718), or
 * past a hold for the user's own (TASK-1749). The delivery's events say whether
 * it did (turns/sendNowClicks.ts); a refusal shows on the message. */
export async function sendQueuedDeliveryNow(messageId: string, botId: string, deliveryId: string): Promise<void> {
  const clicks = useSendNowClicks.getState();
  clicks.begin(messageId, botId, deliveryId);
  try {
    const response = await fetch("/api/chat/delivery/send-now", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deliveryId }),
    });
    if (response.ok) return;
    const { detail } = await apiError(response);
    // Nothing holds it any more: it goes, or went, by itself.
    if (detail === "not_held") clicks.clear(messageId, deliveryId);
    else clicks.refuse(messageId, deliveryId, response.status === 409 ? REFUSALS[String(detail)] ?? STILL_QUEUED : "Couldn't send it now. It's still queued.");
  } catch {
    // No answer: it may have gone in, so don't claim either.
    clicks.refuse(messageId, deliveryId, "Couldn't reach BawtHub. Check your connection and try again.");
  }
}
