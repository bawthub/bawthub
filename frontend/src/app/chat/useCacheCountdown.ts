"use client";

import { useEffect, useState } from "react";

export function remainingCacheMs(untilMs: number | null | undefined, now = Date.now()): number | null {
  if (untilMs == null || !Number.isFinite(untilMs)) return null;
  return Math.max(0, untilMs - now);
}

/** Live remaining time of the latest turn's prompt-cache window; ticks once a second until it expires. */
export function useCacheCountdown(untilMs: number | null | undefined): number | null {
  const [, setTick] = useState(0);
  const remainingMs = remainingCacheMs(untilMs);

  useEffect(() => {
    const initial = remainingCacheMs(untilMs);
    if (initial == null || initial <= 0) return;

    const intervalId = window.setInterval(() => {
      const next = remainingCacheMs(untilMs);
      setTick((tick) => tick + 1);
      if (next != null && next <= 0) window.clearInterval(intervalId);
    }, 1000);
    return () => window.clearInterval(intervalId);
  }, [untilMs]);

  return remainingMs;
}
