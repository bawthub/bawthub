import { senderSettled } from "../chat/unifiedInterBotDeliveryHandler";
import { talkGeneration, useBotRelayPulses } from "./useBotRelayPulses";

/**
 * TASK-2512: a typing bubble whose settling event was missed (reconnect, sleep)
 * would stay up until its cap. On resync, ask each open delivery's durable
 * status and settle the ones that finished. Unknown or failed lookups leave the
 * live state alone.
 */
export async function reconcileBotTalking(fetchImpl: typeof fetch = fetch): Promise<void> {
  const open = Object.keys(useBotRelayPulses.getState().talking);
  await Promise.all(open.map(async (deliveryId) => {
    // A lifecycle event handled while the lookup is pending is newer than its
    // snapshot (e.g. a requeue back to QUEUED) and wins.
    const generation = talkGeneration(deliveryId);
    let row: { status?: unknown; reply_mode?: unknown };
    try {
      const response = await fetchImpl(
        `/api/chat/proxy/v1/inter-bot-deliveries/${encodeURIComponent(deliveryId)}`, { cache: "no-store" });
      if (!response.ok) return;
      row = (await response.json()) as typeof row;
    } catch {
      return;
    }
    if (typeof row?.status !== "string" || talkGeneration(deliveryId) !== generation) return;
    const replyMode = typeof row.reply_mode === "string" ? row.reply_mode : null;
    if (senderSettled(row.status, replyMode)) useBotRelayPulses.getState().hush(deliveryId);
  }));
}
