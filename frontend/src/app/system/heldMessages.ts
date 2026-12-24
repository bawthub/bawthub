import type { QueuedDelivery } from "../chat/turns/ordinaryQueuedDeliveries";

/**
 * TASK-3257: the user's own messages waiting while the server restarts.
 *
 * Counted from the ordinary queued-delivery store, which the app stream
 * already fills (queued receipt) and empties (dispatch, cancel) and which
 * app:resync rehydrates, so no fetch of its own. llm-bawt answers held user
 * messages first, oldest first, once the restart is done.
 *
 * Only messages the server is holding (a system hold, as during a quiesced
 * restart) count. A message waiting behind a busy bot's turn isn't held by
 * a restart, so a restart that holds nothing shows no count. Nor do messages
 * from bots or the system.
 */
export function heldMessageCount(messages: Readonly<Record<string, QueuedDelivery>>): number {
  return Object.values(messages)
    .filter((entry) => !entry.fromOther && entry.state === "queued" && entry.waitReason?.kind === "system_hold").length;
}

/** "1 of your messages waits, sent first when it's back"; null for none. */
export function heldMessagesDetail(count: number): string | null {
  if (count <= 0) return null;
  return count === 1
    ? "1 of your messages waits, sent first when it's back"
    : `${count} of your messages wait, sent first when it's back`;
}
