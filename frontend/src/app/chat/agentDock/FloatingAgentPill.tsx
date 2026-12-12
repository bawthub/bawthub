"use client";

/** Agent timing and token formatting shared by the dock line, the inline
 *  agent summary and the task queue. (The floating pill itself is gone: TASK-3085.) */

import { useEffect, useState } from "react";
import { formatDuration } from "../chatTimestamps";
import { fmtTokens } from "../usage/contextUsage";

/** Live clock that ticks every second, but only while `enabled`. */
export function useNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [enabled]);
  return now;
}

/** Live ticker: whole seconds, otherwise the shared chat format ("1m 05s", "1h 15m"). */
export function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : formatDuration(s * 1000);
}

/** Measured tokens: "—" unknown, "≥X" measured lower bound, "X" complete. */
export function tokenText(tokens: number | null, partial: boolean): string {
  return tokens == null ? "—" : `${partial ? "≥" : ""}${fmtTokens(tokens)}`;
}
