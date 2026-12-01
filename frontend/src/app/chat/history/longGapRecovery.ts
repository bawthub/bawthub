// A short reconnect can rely on event replay. A suspended mobile tab cannot:
// it may have missed both a start and completion before JS ran again.
export const HISTORY_RECONCILE_GAP_MS = 30_000;

// TASK-2029: replay OR reload, not both. A resume gap under this window
// catches up from the server's replayed backlog alone (its cursor lives 30
// min). Past it, the history reload runs and the replayed backlog is dropped.
export const REPLAY_WINDOW_MS = 5 * 60_000;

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
