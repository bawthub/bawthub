import { useQueuedSteers } from "./turns/queuedSteers";

export type TakeBackOutcome = "cancelled" | "started" | "uncertain";

/** Withdraw one message waiting in a running turn, and settle its row by the server's answer. */
export async function cancelQueuedSteer(
  { messageId, turnId, botId, userId }: { messageId: string; turnId: string; botId: string; userId: string },
): Promise<TakeBackOutcome> {
  const settle = (state: "cancelled" | "started") =>
    useQueuedSteers.getState().lifecycle({ message_id: messageId, bot_id: botId, user_id: userId, state });
  useQueuedSteers.getState().cancelling(messageId);
  try {
    const response = await fetch("/api/chat/steer/cancel", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnId, messageId, botId, userId }),
    });
    const body = await response.json().catch(() => null) as { ok?: boolean; detail?: string } | null;
    if (!response.ok || body?.ok !== true) throw new Error(body?.detail || `HTTP ${response.status}`);
    settle("cancelled");
    return "cancelled";
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (detail.includes("steer_already_started")) {
      settle("started");
      return "started";
    }
    // Its turn may be over by now, which the server can't cancel in; the live updates already said the bot read it.
    const state = useQueuedSteers.getState().messages[messageId]?.state;
    if (state === "started" || state === "completed") return "started";
    useQueuedSteers.getState().fail(messageId, detail);
    return "uncertain";
  }
}
