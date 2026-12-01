import { notify } from "../../notifications";
import type { InterBotDeliveryEvent, TurnCompleteEvent, TurnStartEvent } from "../unifiedEventTypes";
import { useChatStore } from "../useChatStore";
import type { DeliveryOutcome } from "./deliveryOutcome";

export const NEW_CONVERSATION_TIMEOUT_MS = 90_000;

/** Keep the shared Send lock through a queued reset, not just HTTP headers.
 * This observer belongs to the request, so pane navigation can't unlock it.
 * It never retries: an expired request may still be queued on the server. */
export function watchNewConversationSubmit({
  botId, userId, release,
}: {
  botId: string;
  userId: string;
  release: () => void;
}) {
  let active = true;
  let messageId: string | null = null;
  let turnId: string | null = null;
  const stop = () => {
    if (!active) return;
    active = false;
    clearTimeout(expiry);
    window.removeEventListener("app:turn-announced", onStart);
    window.removeEventListener("app:turn-complete", onComplete);
    window.removeEventListener("app:ordinary-delivery-terminal", onTerminal);
    release();
  };
  const fail = (error: string) => {
    if (!active) return;
    stop();
    notify.error(`Couldn't confirm the new chat: ${error}`, {
      dedupeKey: `new-chat-${botId}`,
    });
  };
  const onStart = (event: Event) => {
    const turn = (event as CustomEvent<TurnStartEvent>).detail;
    if (turn?.bot_id === botId && turn.user_id === userId &&
        messageId && turn.trigger_message_id === messageId) turnId = turn.turn_id;
  };
  const onComplete = (event: Event) => {
    const turn = (event as CustomEvent<TurnCompleteEvent>).detail;
    if (turn?.bot_id !== botId || turn.user_id !== userId || !messageId) return;
    // Reconnect can replay a completion before announcing its start. That
    // branch still installs the authoritative turn→trigger mapping first.
    const mappedMessage = useChatStore.getState().getBotState(botId).turnToMessageId[turn.turn_id];
    if (turn.turn_id !== turnId && mappedMessage !== messageId) return;
    if (turn.status === "completed") stop();
    else fail(turn.error_text || turn.status);
  };
  const onTerminal = (event: Event) => {
    const delivery = (event as CustomEvent<InterBotDeliveryEvent>).detail;
    if (delivery?.bot_id === botId && delivery.user_id === userId &&
        messageId && delivery.user_message_id === messageId &&
        (delivery.status === "FAILED" || delivery.status === "CANCELLED")) fail(delivery.status);
  };
  const expiry = setTimeout(() => fail(
    "Timed out waiting for acknowledgement. Check Conversations before retrying; the request may still complete.",
  ), NEW_CONVERSATION_TIMEOUT_MS);
  window.addEventListener("app:turn-announced", onStart);
  window.addEventListener("app:turn-complete", onComplete);
  window.addEventListener("app:ordinary-delivery-terminal", onTerminal);
  return {
    stop, fail,
    isActive: () => active,
    isDispatched: () => messageId !== null,
    bind: (id: string) => { messageId = id; },
    onDelivery: (outcome: DeliveryOutcome) => {
      if (!outcome.ok) fail(outcome.error);
      // A queue/admission ACK isn't a fresh-session acknowledgement yet.
      else if (outcome.kind === "complete") stop();
    },
  };
}

export type NewConversationSubmit = ReturnType<typeof watchNewConversationSubmit>;
