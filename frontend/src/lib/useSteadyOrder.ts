import { useEffect, useState } from "react";

/** Starts this close together become one move. */
export const GATHER_MS = 250;

/**
 * Keep a live-sorted list in place on screen (TASK-3518). Rows sorted by live
 * activity (working first, most recent first) jumped position on every turn
 * start and end, which read as cards flashing. Once an order is kept, rows that
 * leave drop out, new rows join at the end in their sorted place, and the item
 * data itself still updates.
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

/**
 * The order after `started` began working (TASK-4883): pinned, then everyone
 * working, then the rest, each keeping their relative order. Unchanged when no
 * idle row stands ahead of a starting one.
 */
export function workingForward(
  keys: readonly string[],
  working: ReadonlySet<string>,
  started: readonly string[],
  pinned: readonly string[] = [],
): readonly string[] {
  const loose = keys.filter((key) => !pinned.includes(key));
  const firstIdle = loose.findIndex((key) => !working.has(key));
  if (firstIdle < 0 || !started.some((key) => loose.indexOf(key) > firstIdle)) return keys;
  return [
    ...keys.filter((key) => pinned.includes(key)),
    ...loose.filter((key) => working.has(key)),
    ...loose.filter((key) => !working.has(key)),
  ];
}

interface SteadyOrderOptions {
  /** Until then the sorted order passes straight through. */
  ready: boolean;
  /** Rows at work now. One that starts moves up to the others; finishing moves nothing. */
  working: ReadonlySet<string>;
  /** Rows that stay in front of the working ones. */
  pinned?: readonly string[];
  /** Starts wait while this is true, such as while a finger is on the row. */
  hold?: boolean;
  /** A change (a user action such as pinning, or a new visit) sorts again at once. */
  resetKey?: string;
}

interface Kept {
  reset: string;
  keys: readonly string[];
  /** The working rows this order already accounts for. */
  working: readonly string[];
}

export function useSteadyOrder<T>(
  sorted: readonly T[],
  keyOf: (item: T) => string,
  { ready, working, pinned, hold = false, resetKey = "" }: SteadyOrderOptions,
): T[] {
  // Kept order lives in state, adjusted during render (React's "storing
  // information from previous renders" pattern), keyed by resetKey.
  const [kept, setKept] = useState<Kept | null>(null);
  const [gathered, setGathered] = useState(false);
  const previous = kept?.reset === resetKey ? kept : null;
  const result = steadyOrder(sorted, keyOf, previous?.keys ?? null);
  const started = ready && previous ? [...working].filter((key) => !previous.working.includes(key)) : [];
  const waiting = started.length > 0 && !hold;

  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setGathered(true), GATHER_MS);
    return () => { clearTimeout(timer); setGathered(false); };
  }, [waiting]);

  if (ready) {
    let next: Kept = { reset: resetKey, keys: result.map(keyOf), working: [...working] };
    if (waiting && gathered) next.keys = workingForward(next.keys, working, started, pinned);
    // Starts not yet acted on stay out of the record; a finish leaves it, so the next start counts.
    else if (previous) next = { ...next, working: previous.working.filter((key) => working.has(key)) };
    if (!previous || !sameKeys(previous.keys, next.keys) || !sameKeys(previous.working, next.working)) setKept(next);
  } else if (kept && !previous) {
    setKept(null);
  }
  return result;
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((key, i) => key === b[i]);
}
