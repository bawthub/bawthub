import { deduplicateMessages, type Message } from "../useChatStore";
import { toEpochSeconds } from "@/lib/dates";

export function oldestForPage(hasMore: boolean, oldest: number | null, messages: Message[]): number | null {
  return hasMore && oldest === null ? toEpochSeconds(messages[0]?.timestamp) : oldest;
}

/** Whether the new rows start at one already loaded. If not, more was said in
 * between than one page holds: scrolling up has to go on from the new rows, or
 * the messages in the gap could never be reached. */
function continues(existing: Message[], tail: Message[]): boolean {
  return !!tail[0]?.id && existing.some((message) => message.id === tail[0].id);
}

/** Replace the DB-covered recent window, retaining pages older than it.
 * Old rows have not been revalidated here; preserve the reader's position
 * until they navigate rather than deleting the text under their scroll lock. */
export function resolveRecentHistory({
  existing: loaded, tail, authoritativeTail, showLoading, scopeMatches,
  hasMore, oldest, previousHasMore, previousOldest, isPendingLocal, arrived,
}: {
  existing: Message[];
  tail: Message[];
  /** TASK-1822: a local row the server can't have yet (a queued send whose
   * delivery hasn't dispatched) survives any replacement of the tail. */
  isPendingLocal?: (message: Message) => boolean;
  /** TASK-4870: a row that came after this read was asked for, so its absence
   * says nothing. Kept whatever the scope was: a read ends with its scope. */
  arrived?: (message: Message) => boolean;
  authoritativeTail: boolean;
  showLoading: boolean;
  scopeMatches: boolean;
  hasMore: boolean;
  oldest: number | null;
  previousHasMore: boolean;
  previousOldest: number | null;
}): { messages: Message[]; hasMore: boolean; oldest: number | null } {
  // TASK-4542: once saved, a queued bubble drawn from its delivery gives way to
  // the saved copy, which sits where the bot got it.
  const saved = new Set(tail.map((message) => message.id));
  const replaced = loaded.some((message) => message.unsent && saved.has(message.id));
  const existing = replaced ? loaded.filter((message) => !message.unsent || !saved.has(message.id)) : loaded;
  const keepPending = (messages: Message[]): Message[] => {
    const ids = new Set(messages.map((message) => message.id));
    const pending = existing.filter((message) => !ids.has(message.id)
      && (arrived?.(message) || (scopeMatches && isPendingLocal?.(message))));
    return pending.length ? deduplicateMessages([...messages, ...pending]) : messages;
  };
  if (authoritativeTail) {
    const rebase = rebaseRecentTail({ existing, tail, scopeMatches, hasMore, previousHasMore, previousOldest });
    return { ...rebase, messages: keepPending(rebase.messages), oldest: rebase.oldest ?? oldest };
  }
  if (showLoading) return { messages: keepPending(tail), hasMore, oldest };
  // The older pages stay in the list, so the scroll-up position stays with them.
  const keepsOlderPages = scopeMatches && (!hasMore || continues(existing, tail)) && previousOldest !== null && (oldest === null || previousOldest < oldest);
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
  const cutoff = toEpochSeconds(tail[0]?.timestamp);
  if (!scopeMatches || !hasMore || cutoff === null) {
    return { messages: tail, hasMore, oldest: null };
  }
  const older = existing.filter((message) => {
    const timestamp = toEpochSeconds(message.timestamp);
    return timestamp !== null && timestamp < cutoff;
  });
  if (!older.length) return { messages: tail, hasMore, oldest: null };
  const messages = deduplicateMessages([...older, ...tail]);
  if (!continues(existing, tail)) return { messages, hasMore, oldest: null };
  return {
    messages,
    hasMore: previousHasMore,
    oldest: previousOldest ?? toEpochSeconds(older[0]?.timestamp),
  };
}
