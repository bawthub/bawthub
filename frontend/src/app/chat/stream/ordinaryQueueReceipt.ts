import { useChatStore } from "../useChatStore";

export interface OrdinaryQueueReceipt {
  object: "chat.completion.queued" | "chat.completion.in_flight";
  turn_id: string;
  user_message_id: string;
  assistant_message_id: string;
  delivery_id?: string;
  status?: string;
  /** TASK-1676: why a QUEUED delivery waits (see `parseWaitReason`). */
  wait_reason?: unknown;
  /** TASK-4901: the message sent, when it was added to the waiting one the ids
   * above name, and that one's whole text. */
  joined_message_id?: string;
  joined_text?: string;
}

/** A queued ACK is not a completed HTTP reply or another executing turn. */
export function parseOrdinaryQueueReceipt(value: unknown): OrdinaryQueueReceipt | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.object !== "chat.completion.queued" && candidate.object !== "chat.completion.in_flight") return null;
  if (![candidate.turn_id, candidate.user_message_id, candidate.assistant_message_id].every(
    (id) => typeof id === "string" && id.length > 0,
  )) throw new Error("Incomplete ordinary turn acknowledgement");
  if (candidate.object === "chat.completion.queued" &&
      (typeof candidate.delivery_id !== "string" || !candidate.delivery_id)) {
    throw new Error("Queued turn has no delivery ID");
  }
  return candidate as unknown as OrdinaryQueueReceipt;
}

/** Clear only the optimistic request's pointers, restoring the live turn's
 * trigger when known. A turn_start for this request can beat its queued ACK;
 * in that case its own mapping is authoritative and must not be undone. */
export function releaseQueuedRequestPointers(botId: string, receipt: OrdinaryQueueReceipt): void {
  const store = useChatStore.getState();
  const bot = store.getBotState(botId);
  if (bot.turnToMessageId[receipt.turn_id] === receipt.user_message_id &&
      (store.activeTurnsByBot[botId] ?? []).includes(receipt.turn_id)) return;
  const previous = [...(store.activeTurnsByBot[botId] ?? [])].reverse()
    .map((id) => bot.turnToMessageId[id])
    .find((id) => id && id !== receipt.user_message_id)
    ?? (bot.activeStreamMessageId !== receipt.user_message_id ? bot.activeStreamMessageId : null);
  if (bot.activeStreamMessageId === receipt.user_message_id) {
    store.setActiveStreamMessageId(botId, previous);
  }
  if (bot.lastStreamUserMsgId === receipt.user_message_id) {
    store.setLastStreamUserMsgId(botId, previous);
  }
}
