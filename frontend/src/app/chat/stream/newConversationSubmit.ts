import { notify } from "@/lib/notifications/notify";
import { turnErrorText } from "@/lib/turnErrorText";
import { useChatStore } from "../useChatStore";
import type { DeliveryOutcome } from "./deliveryOutcome";
import { onAppEvent } from "@/lib/appEvents";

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
    offStart();
    offComplete();
    offTerminal();
    release();
  };
  const fail = (error: string) => {
    if (!active) return;
    stop();
    notify.error(`Couldn't confirm the new chat: ${error}`, {
      dedupeKey: `new-chat-${botId}`,
    });
  };
  const offStart = onAppEvent("app:turn-announced", (turn) => {
    if (turn?.bot_id === botId && turn.user_id === userId &&
        messageId && turn.trigger_message_id === messageId) turnId = turn.turn_id;
  });
  const offComplete = onAppEvent("app:turn-complete", (turn) => {
    if (turn?.bot_id !== botId || turn.user_id !== userId || !messageId) return;
    // Reconnect can replay a completion before announcing its start. That
    // branch still installs the authoritative turn→trigger mapping first.
    const mappedMessage = useChatStore.getState().getBotState(botId).turnToMessageId[turn.turn_id];
    if (turn.turn_id !== turnId && mappedMessage !== messageId) return;
    if (turn.status === "completed") stop();
    else fail(turnErrorText(turn.error_text) || turn.status);
  });
  const offTerminal = onAppEvent("app:ordinary-delivery-terminal", (delivery) => {
    if (delivery?.bot_id === botId && delivery.user_id === userId &&
        messageId && delivery.user_message_id === messageId &&
        (delivery.status === "FAILED" || delivery.status === "CANCELLED")) fail(delivery.status);
  });
  const expiry = setTimeout(() => fail(
    "Timed out waiting for acknowledgement. Check Conversations before retrying; the request may still complete.",
  ), NEW_CONVERSATION_TIMEOUT_MS);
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
