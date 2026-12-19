import { useState } from "react";

/**
 * Keep a live-sorted list in place on screen (TASK-3518). Rows sorted by live
 * activity (working first, most recent first) jumped position on every turn
 * start and end, which read as cards flashing. Once `ready`, the first sorted
 * order is kept: rows that leave drop out, new rows join at the end in their
 * sorted place, and the item data itself still updates. A new page visit
 * sorts again. Before `ready` the sorted order passes straight through.
 */
export function steadyOrder<T>(
  sorted: readonly T[],
  keyOf: (item: T) => string,
  previous: readonly string[] | null,
): T[] {
  if (!previous) return [...sorted];
  const byKey = new Map(sorted.map((item) => [keyOf(item), item]));
  const kept = previous.flatMap((key) => {
    const item = byKey.get(key);
    return item === undefined ? [] : [item];
  });
  const known = new Set(previous);
  return [...kept, ...sorted.filter((item) => !known.has(keyOf(item)))];
}

/** `resetKey` changing (a user action such as pinning) sorts again at once. */
export function useSteadyOrder<T>(
  sorted: readonly T[],
  keyOf: (item: T) => string,
  ready: boolean,
  resetKey = "",
): T[] {
  // Kept order lives in state, adjusted during render (React's "storing
  // information from previous renders" pattern), keyed by resetKey.
  const [kept, setKept] = useState<{ reset: string; keys: string[] | null }>({ reset: resetKey, keys: null });
  const previous = kept.reset === resetKey ? kept.keys : null;
  const result = steadyOrder(sorted, keyOf, previous);
  if (ready) {
    const keys = result.map(keyOf);
    if (kept.reset !== resetKey || !sameKeys(kept.keys, keys)) setKept({ reset: resetKey, keys });
  } else if (kept.reset !== resetKey) {
    setKept({ reset: resetKey, keys: null });
  }
  return result;
}

function sameKeys(a: readonly string[] | null, b: readonly string[]): boolean {
  return a !== null && a.length === b.length && a.every((key, i) => key === b[i]);
}
