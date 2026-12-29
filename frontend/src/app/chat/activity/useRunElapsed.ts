import { useEffect, useState } from "react";

/** "1:14" since `startIso`, ticking each second. Null until the first tick
 *  (unless `immediate`), and when the start is unknown. */
export function useRunElapsed(startIso: string, immediate = false): string | null {
  const [now, setNow] = useState<number | null>(() => (immediate ? Date.now() : null));
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const start = Date.parse(startIso);
  if (now === null || !Number.isFinite(start)) return null;
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
