import { messageTimestampToEpochSeconds } from "../chatTimestamps";
import { deduplicateMessages, type Message } from "../useChatStore";

export function oldestForPage(hasMore: boolean, oldest: number | null, messages: Message[]): number | null {
  return hasMore && oldest === null ? messageTimestampToEpochSeconds(messages[0]?.timestamp) : oldest;
}

/** Replace the DB-covered recent window, retaining pages older than it.
 * Old rows have not been revalidated here; preserve the reader's position
 * until they navigate rather than deleting the text under their scroll lock. */
export function resolveRecentHistory({
  existing, tail, authoritativeTail, showLoading, scopeMatches,
  hasMore, oldest, previousHasMore, previousOldest, isPendingLocal,
}: {
  existing: Message[];
  tail: Message[];
  /** TASK-1822: a local row the server can't have yet (a queued send whose
   * delivery hasn't dispatched) survives any replacement of the tail. */
  isPendingLocal?: (message: Message) => boolean;
  authoritativeTail: boolean;
  showLoading: boolean;
  scopeMatches: boolean;
  hasMore: boolean;
  oldest: number | null;
  previousHasMore: boolean;
  previousOldest: number | null;
}): { messages: Message[]; hasMore: boolean; oldest: number | null } {
  const keepPending = (messages: Message[]): Message[] => {
    if (!isPendingLocal || !scopeMatches) return messages;
    const ids = new Set(messages.map((message) => message.id));
    const pending = existing.filter((message) => !ids.has(message.id) && isPendingLocal(message));
    return pending.length ? deduplicateMessages([...messages, ...pending]) : messages;
  };
  if (authoritativeTail) {
    const rebase = rebaseRecentTail({ existing, tail, scopeMatches, hasMore, previousHasMore, previousOldest });
    return { ...rebase, messages: keepPending(rebase.messages), oldest: rebase.oldest ?? oldest };
  }
  if (showLoading) return { messages: keepPending(tail), hasMore, oldest };
  // The older pages stay in the list, so the scroll-up position stays with them.
  const keepsOlderPages = scopeMatches && previousOldest !== null && (oldest === null || previousOldest < oldest);
  return {
    messages: sameRowsOrMerged(existing, deduplicateMessages([...existing, ...tail])),
    hasMore: keepsOlderPages ? previousHasMore : hasMore,
    oldest: keepsOlderPages ? previousOldest : oldest,
  };
}

/** TASK-3013: a background sync that adds nothing keeps the existing array,
 * so a quiet resync doesn't hand the list a new reference and redraw it. */
function sameRowsOrMerged(existing: Message[], merged: Message[]): Message[] {
  if (merged.length !== existing.length) return merged;
  return merged.every((message, index) => message === existing[index]) ? existing : merged;
}

export function rebaseRecentTail({
  existing, tail, scopeMatches, hasMore, previousHasMore, previousOldest,
}: {
  existing: Message[];
  tail: Message[];
  scopeMatches: boolean;
  hasMore: boolean;
  previousHasMore: boolean;
  previousOldest: number | null;
}): { messages: Message[]; hasMore: boolean; oldest: number | null } {
  const cutoff = messageTimestampToEpochSeconds(tail[0]?.timestamp);
  if (!scopeMatches || !hasMore || cutoff === null) {
    return { messages: tail, hasMore, oldest: null };
  }
  const older = existing.filter((message) => {
    const timestamp = messageTimestampToEpochSeconds(message.timestamp);
    return timestamp !== null && timestamp < cutoff;
  });
  if (!older.length) return { messages: tail, hasMore, oldest: null };
  return {
    messages: deduplicateMessages([...older, ...tail]),
    hasMore: previousHasMore,
    oldest: previousOldest ?? messageTimestampToEpochSeconds(older[0]?.timestamp),
  };
}
