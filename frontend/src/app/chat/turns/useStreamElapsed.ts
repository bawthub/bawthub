import { useEffect, useRef, useState } from "react";

/**
 * Live turn clock: `elapsed` ticks (100ms) while `active` and `startedAt` is
 * known; when the turn stops, `final` keeps the last measured span for this
 * session. The completed footer uses that final span only when a durable
 * prompt-to-reply duration is not yet available.
 */
export function useStreamElapsed(
  active: boolean,
  startedAt: number | null | undefined,
): { elapsed: number | null; final: number | null } {
  const [elapsed, setElapsed] = useState<number | null>(null);
  const [final, setFinal] = useState<number | null>(null);
  const lastRef = useRef<number | null>(null);
  useEffect(() => {
    if (!active || !startedAt) {
      if (lastRef.current != null) setFinal(lastRef.current);
      setElapsed(null);
      return;
    }
    setFinal(null);
    const tick = () => {
      const value = Date.now() - startedAt;
      lastRef.current = value;
      setElapsed(value);
    };
    tick();
    const id = setInterval(tick, 100);
    return () => clearInterval(id);
  }, [active, startedAt]);
  return { elapsed, final };
}
