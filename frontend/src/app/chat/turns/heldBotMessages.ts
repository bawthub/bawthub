import { normalizeMessageAuthor } from "../messageAuthor";
import { eventTargetsDisplayedThread, getCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import type { InterBotDeliveryEvent } from "../unifiedEventTypes";
import { useChatStore } from "../useChatStore";
import { useOrdinaryQueuedDeliveries } from "./ordinaryQueuedDeliveries";
import type { WaitReason } from "./queuedWaitReason";
import { useStartingOrdinaryTurns } from "./startingQueuedTurns";

/**
 * TASK-4004: messages from bots and the system that their bot hasn't got yet.
 *
 * llm-bawt sends `held_message` with each waiting lifecycle event and hydrate
 * row. QUEUED: nothing is saved until the turn starts, so the bubble is drawn
 * from it, marked `unsent`. STEERING: `steer_message` brings the saved bubble,
 * so this only labels it. The label lives in the queued store, as for the
 * user's own sends.
 */
export interface HeldMessage {
  messageId: string;
  userId: string | null;
  /** Null when the server picks the conversation as the turn starts. */
  sessionId: string | null;
  text: string;
  author: unknown;
}

export function parseHeldMessage(raw: unknown): HeldMessage | null {
  if (!raw || typeof raw !== "object") return null;
  const held = raw as Record<string, unknown>;
  if (typeof held.message_id !== "string" || !held.message_id || typeof held.text !== "string") return null;
  return {
    messageId: held.message_id,
    userId: typeof held.user_id === "string" && held.user_id ? held.user_id : null,
    sessionId: typeof held.session_id === "string" && held.session_id ? held.session_id : null,
    text: held.text,
    author: held.author,
  };
}

function findMessage(botId: string, messageId: string) {
  return useChatStore.getState().getBotState(botId).messages.find((message) => message.id === messageId);
}

/** Draw a queued message's bubble, unless its row is already on screen. */
export function drawHeldMessage(botId: string, held: HeldMessage, timestamp: number): void {
  // Without a pinned conversation it goes to the bot's current one, which only
  // the continuous view is sure to be showing.
  if (!held.sessionId && getCurrentDisplayedThread(botId) !== null) return;
  if (!eventTargetsDisplayedThread(botId, held.sessionId) || findMessage(botId, held.messageId)) return;
  useChatStore.getState().upsertMessage(botId, {
    id: held.messageId, role: "user", content: held.text, timestamp,
    author: normalizeMessageAuthor(held.author), unsent: true,
  });
}

/** Remove a bubble drawn from its delivery. Also for when the saved copy comes:
 * that belongs where the bot got it, not where it queued. */
export function removeUnsentMessage(botId: string, messageId: string): void {
  if (findMessage(botId, messageId)?.unsent) useChatStore.getState().removeMessage(botId, messageId);
}

/** The message was never delivered, or went in with another: nothing is left to show. */
export function dropHeldMessage(botId: string, messageId: string, deliveryId: string): void {
  useOrdinaryQueuedDeliveries.getState().retire(messageId, deliveryId);
  useStartingOrdinaryTurns.getState().end(messageId, deliveryId);
  removeUnsentMessage(botId, messageId);
}

const isFuture = (iso: string | null | undefined) => !!iso && Date.parse(iso) > Date.now();

/** Apply one lifecycle event of a delivery that isn't the user's own chat. */
export function applyHeldLifecycle(event: InterBotDeliveryEvent, waitReason: WaitReason | null): void {
  const { delivery_id: deliveryId, target_bot_id: botId, status } = event;
  const queued = useOrdinaryQueuedDeliveries.getState();
  const starting = useStartingOrdinaryTurns.getState();
  if (status === "QUEUED" || status === "STEERING") {
    const held = parseHeldMessage(event.held_message);
    if (!held) return;
    queued.held(held.messageId, botId, deliveryId, status === "STEERING", waitReason ?? undefined);
    if (status === "QUEUED") drawHeldMessage(botId, held, event.ts || Date.now() / 1000);
    // The same marker as the user's own send keeps an idle bot's row in place.
    // A retry waiting for its time isn't about to start.
    if (status === "QUEUED" && !isFuture(event.next_retry_at) && findMessage(botId, held.messageId)) {
      starting.queued(held.messageId, botId, deliveryId, waitReason ?? undefined);
    } else starting.end(held.messageId, deliveryId);
    return;
  }
  // Later events name only the delivery.
  const messageId = Object.entries(queued.messages)
    .find(([, entry]) => entry.fromOther && entry.deliveryId === deliveryId)?.[0];
  if (messageId && (status === "FAILED" || status === "CANCELLED" || event.delivery_mode === "batched")) {
    dropHeldMessage(botId, messageId, deliveryId);
  } else if (messageId) {
    queued.retire(messageId, deliveryId);
    if (status === "DISPATCHING" && findMessage(botId, messageId)) starting.dispatching(messageId, botId, deliveryId);
  }
  if (status !== "DISPATCHING") {
    for (const [id, entry] of Object.entries(starting.messages)) if (entry.deliveryId === deliveryId) starting.end(id, deliveryId);
  }
}
