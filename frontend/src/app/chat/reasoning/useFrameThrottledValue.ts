"use client";

import React from "react";

/**
 * TASK-2052: a local model can stream reasoning in hundreds of tiny deltas a
 * second. Live reasoning surfaces only need the latest text once per painted
 * frame, so coalesce intermediate values into one update per animation frame.
 * When `live` is off, or `key` (e.g. the turn) changes, the current value
 * passes straight through, so completed or new-turn text is never stale.
 */
export function useFrameThrottledValue<T>(value: T, live: boolean, key?: string): T {
  const [shown, setShown] = React.useState<{ key?: string; value: T }>({ key, value });
  const latestRef = React.useRef({ key, value });
  const frameRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    latestRef.current = { key, value };
    if (!live) {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      return;
    }
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      setShown(latestRef.current);
    });
  }, [key, live, value]);

  React.useEffect(() => () => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
  }, []);

  return live && shown.key === key ? shown.value : value;
}
