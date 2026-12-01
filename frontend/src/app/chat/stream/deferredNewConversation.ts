import type { TurnStartEvent, InterBotDeliveryEvent } from "../unifiedEventTypes";

/** A /new changes this pane only when its exact request actually starts.
 * Queued receipts and unrelated bot/thread starts cannot move the sender. */
export function watchNewConversationStart({
  botId, userId, userMessageId, onStart, onStop,
}: {
  botId: string;
  userId: string;
  userMessageId: string;
  onStart: () => void;
  onStop?: () => void;
}): () => void {
  let active = true;
  const cleanup = () => {
    if (!active) return;
    active = false;
    clearTimeout(expiry);
    window.removeEventListener("app:turn-announced", handleStart);
    window.removeEventListener("app:ordinary-delivery-terminal", handleTerminal);
    onStop?.();
  };
  const handleStart = (event: Event) => {
    const turn = (event as CustomEvent<TurnStartEvent>).detail;
    if (turn?.bot_id !== botId || turn.user_id !== userId ||
        turn.trigger_message_id !== userMessageId) return;
    cleanup();
    onStart();
  };
  const handleTerminal = (event: Event) => {
    const delivery = (event as CustomEvent<InterBotDeliveryEvent>).detail;
    if (delivery?.bot_id === botId && delivery.user_id === userId &&
        delivery.user_message_id === userMessageId &&
        (delivery.status === "CANCELLED" || delivery.status === "FAILED")) cleanup();
  };
  // A delivery can wait for hours; the original tab need not hold a listener
  // forever if no terminal SSE arrives. Navigation after expiry is manual.
  const expiry = setTimeout(cleanup, 60 * 60 * 1000);
  window.addEventListener("app:turn-announced", handleStart);
  window.addEventListener("app:ordinary-delivery-terminal", handleTerminal);
  return cleanup;
}
