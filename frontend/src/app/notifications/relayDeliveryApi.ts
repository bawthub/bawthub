export type DeliveryAction = "retry" | "cancel";

export interface DeliveryActionReceipt {
  deliveryId: string;
  status: string;
  duplicate: boolean;
}

/** Commands go to the app-owned durable outbox, never directly to a bridge.
 * The existing SSE subscription remains the only lifecycle event source. */
export async function postRelayDeliveryAction(
  deliveryId: string, action: DeliveryAction,
): Promise<DeliveryActionReceipt> {
  const response = await fetch(
    `/api/chat/proxy/v1/inter-bot-deliveries/${encodeURIComponent(deliveryId)}/${action}`,
    { method: "POST" },
  );
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = body && typeof body === "object" && "detail" in body && typeof body.detail === "string"
      ? body.detail : `Request failed (${response.status})`;
    throw new Error(detail);
  }
  if (!body || typeof body !== "object" || !("delivery_id" in body) ||
      typeof body.delivery_id !== "string" || !("status" in body) ||
      typeof body.status !== "string") {
    throw new Error("Delivery result was not confirmed. You can safely try again.");
  }
  return {
    deliveryId: body.delivery_id,
    status: body.status,
    duplicate: "duplicate" in body && body.duplicate === true,
  };
}
