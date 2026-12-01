/**
 * Tracks overlapping optimistic reorders so a failure is reconciled only once
 * every outstanding request has settled. Rolling back per request is wrong when
 * drags overlap: "the order before this drag" may itself be an earlier
 * optimistic order that also failed.
 */
export function createReorderReconciler<T>() {
  let inFlight = 0;
  let failed = false;
  let base: T | null = null;
  const optimistic = new Set<T>();

  return {
    /** Record a drag: `before` is the order shown when it started, `after` its optimistic order. */
    begin(before: T, after: T) {
      if (inFlight === 0) base = before;
      inFlight += 1;
      optimistic.add(after);
    },
    /**
     * Record a settled request. Returns null while others are outstanding.
     * Once all settle, returns a state updater when any failed: it restores the
     * order from before the first overlapping drag, unless the shown order is no
     * longer one of ours (for example, refreshed props), which it keeps.
     */
    settle(ok: boolean): { restore: ((current: T) => T) | null } | null {
      inFlight -= 1;
      if (!ok) failed = true;
      if (inFlight > 0) return null;
      const pending = new Set(optimistic);
      const original = base as T;
      const restore = failed ? (current: T) => (pending.has(current) ? original : current) : null;
      optimistic.clear();
      base = null;
      failed = false;
      return { restore };
    },
  };
}
