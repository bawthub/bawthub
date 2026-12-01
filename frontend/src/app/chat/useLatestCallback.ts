"use client";

/**
 * A callback with ONE identity for the component's lifetime that always runs
 * the latest render's implementation.
 *
 * For handlers passed to memoized children (e.g. `Composer`) whose bodies
 * close over per-render values such as stream state: a fresh closure each
 * render would defeat the child's memo on every streamed token (TASK-1339).
 * The ref syncs in a layout effect, before any post-commit user event can
 * fire, so it never runs a stale implementation. Event-time only: do not call
 * it during render.
 */
import { useCallback, useLayoutEffect, useRef } from "react";

export function useLatestCallback<Args extends unknown[], R>(
  fn: (...args: Args) => R,
): (...args: Args) => R {
  const ref = useRef(fn);
  useLayoutEffect(() => { ref.current = fn; });
  return useCallback((...args: Args) => ref.current(...args), []);
}
