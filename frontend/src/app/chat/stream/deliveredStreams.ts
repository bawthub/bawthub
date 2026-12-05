/**
 * TASK-2767: which replies this tab already received in full over its own
 * HTTP stream. Turn completion reads it to decide whether a history reload is
 * needed: a fully streamed reply is already committed locally, and reloading
 * then replaces the message list for no reason (the composer context bar
 * blinked on every turn end). Only a resume or a dropped/failed stream reloads.
 *
 * Keyed by bot + assistant message id (the frontend-minted id the server
 * echoes as turn_complete.assistant_message_id), so a sibling continuation on
 * the same prompt can't vouch for another reply. Marked only on proof that the
 * whole reply was committed: the HTTP protocol terminal, or the completion's
 * authoritative final text. Entries are consumed by turn completion and bounded.
 */
const delivered = new Set<string>();
const MAX_ENTRIES = 200;

const keyOf = (botId: string, assistantMessageId: string) => `${botId}:${assistantMessageId}`;

/** Record a reply that arrived whole on this tab's stream. Empty replies
 *  (queued receipts, refused sends) don't count: their turn runs later. */
export function markStreamDelivered(botId: string, assistantMessageId: string, content: string): void {
  if (!botId || !assistantMessageId || !content.trim()) return;
  delivered.add(keyOf(botId, assistantMessageId));
  if (delivered.size > MAX_ENTRIES) delivered.delete(delivered.values().next().value!);
}

/** Open local streams, keyed like `delivered`, with turn-end readers waiting
 *  for their outcome. A plain bot's turn_complete can beat its HTTP [DONE]. */
const open = new Map<string, Array<() => void>>();

export function openStreamDelivery(botId: string, assistantMessageId: string): void {
  if (botId && assistantMessageId) open.set(keyOf(botId, assistantMessageId), []);
}

/** The stream ended (any outcome); wake readers. Call after any mark. */
export function closeStreamDelivery(botId: string, assistantMessageId: string): void {
  const key = keyOf(botId, assistantMessageId);
  const waiters = open.get(key);
  open.delete(key);
  waiters?.forEach((wake) => wake());
}

/** Like consumeStreamDelivered, but if this reply's stream is still open,
 *  wait (bounded) for it to end first. An open stream alone never counts. */
export function awaitStreamDelivered(
  botId: string,
  assistantMessageId: string | null | undefined,
  timeoutMs = 5000,
): Promise<boolean> {
  if (!assistantMessageId) return Promise.resolve(false);
  const key = keyOf(botId, assistantMessageId);
  const waiters = open.get(key);
  if (delivered.has(key) || !waiters) return Promise.resolve(consumeStreamDelivered(botId, assistantMessageId));
  return new Promise((resolve) => {
    let done = false;
    const wake = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(consumeStreamDelivered(botId, assistantMessageId));
    };
    const timer = setTimeout(wake, timeoutMs);
    waiters.push(wake);
  });
}

/** True once if this assistant reply was delivered whole by a local stream. */
export function consumeStreamDelivered(botId: string, assistantMessageId: string | null | undefined): boolean {
  if (!assistantMessageId) return false;
  return delivered.delete(keyOf(botId, assistantMessageId));
}

/** Turn end reloads history only when the local stream didn't deliver the
 *  reply (a resume, another tab's turn, or a dropped stream) or the turn failed. */
export function turnEndNeedsHistory({ delivered, failed }: { delivered: boolean; failed: boolean }): boolean {
  return !delivered || failed;
}

/** Tests only. */
export function resetDeliveredStreams(): void {
  delivered.clear();
  open.clear();
}
