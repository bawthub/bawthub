import type { PendingQuestion, ResolvedQuestion } from "./useChatStore";

type Bucket<T> = Record<string, T>;

/**
 * TASK-3306: merge a server snapshot into a bot's question buckets without
 * undoing stream events that landed while the request was in flight. `start*`
 * are the buckets when the request began, `now*` the buckets on arrival.
 * Anything the stream added, resolved or cleared since the start wins over
 * the (older) snapshot; everything else follows the server.
 */
export function mergeQuestionSnapshot(
  snapshot: { pending: PendingQuestion[]; resolved: ResolvedQuestion[] },
  start: { pending?: Bucket<PendingQuestion>; resolved?: Bucket<ResolvedQuestion> },
  now: { pending?: Bucket<PendingQuestion>; resolved?: Bucket<ResolvedQuestion> },
): { pending: PendingQuestion[]; resolved: ResolvedQuestion[] } {
  const p0 = start.pending ?? {}, p1 = now.pending ?? {};
  const r0 = start.resolved ?? {}, r1 = now.resolved ?? {};
  const newlyResolved = Object.values(r1).filter((q) => r0[q.toolUseId] !== q);
  const newlyPending = Object.values(p1).filter((q) => p0[q.toolUseId] !== q);
  const gone = new Set([
    ...newlyResolved.map((q) => q.toolUseId),
    ...Object.keys(p0).filter((id) => !(id in p1)),
  ]);
  const fresh = new Set(newlyPending.map((q) => q.toolUseId));
  const resolvedIds = new Set(newlyResolved.map((q) => q.toolUseId));
  // A close recorded before its row loaded has no question text; the
  // snapshot's copy of the row supplies it.
  const snapArgs = new Map<string, unknown>(
    [...snapshot.pending, ...snapshot.resolved].map((q) => [q.toolUseId, q.arguments]),
  );
  const filled = newlyResolved.map((q) =>
    q.arguments == null && snapArgs.get(q.toolUseId) != null ? { ...q, arguments: snapArgs.get(q.toolUseId) } : q,
  );
  return {
    pending: [
      ...snapshot.pending.filter((q) => !gone.has(q.toolUseId) && !fresh.has(q.toolUseId)),
      ...newlyPending,
    ],
    resolved: [
      ...snapshot.resolved.filter((q) => !resolvedIds.has(q.toolUseId)),
      ...filled,
    ],
  };
}

/** Statuses that mean the user (here or in another window) closed the question,
 *  by answering, skipping or starting a new chat instead. */
const USER_CLOSED = new Set(["answered", "skipped", "unanswered"]);

/**
 * TASK-3306: the ids of questions that left the pending set without the user
 * answering or skipping them (turn ended, cancelled, superseded, abandoned).
 * Those leave an ordinary composer plus a plain "question expired" line.
 */
export function expiredQuestionIds(
  previousIds: readonly string[],
  currentIds: ReadonlySet<string>,
  resolved: Record<string, ResolvedQuestion> | undefined,
): string[] {
  return previousIds.filter((id) => {
    if (currentIds.has(id)) return false;
    const status = resolved?.[id]?.status;
    return !status || !USER_CLOSED.has(status);
  });
}
