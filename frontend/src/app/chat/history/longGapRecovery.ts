// A short reconnect can rely on event replay. A suspended mobile tab cannot:
// it may have missed both a start and completion before JS ran again.
export const HISTORY_RECONCILE_GAP_MS = 30_000;

// TASK-3691: whether a resume needs a history reload is the server's
// since_replay verdict (useUnifiedEventStream), not the length of the gap.

export function resumeGapMs(
  pendingHiddenOrIdleMs: number,
  disconnectedAt: number | null,
  now: number,
): number {
  return Math.max(pendingHiddenOrIdleMs, disconnectedAt === null ? 0 : now - disconnectedAt);
}

export function recoveryBotIds(
  locallyTracked: Iterable<string>,
  serverActive: Iterable<string>,
  displayed: Iterable<string>,
): string[] {
  return [...new Set([...locallyTracked, ...serverActive, ...displayed])];
}
