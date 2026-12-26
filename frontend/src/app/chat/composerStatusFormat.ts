import { formatClock, formatTokens } from "@/lib/format";

/** Five-character faces fit the single recovered composer button (36px). */
export const formatCompactContext = (tokens: number): string => formatTokens(tokens, { k: 0, whole: 10 });

export function formatTurnElapsed(elapsedMs: number, compact = false): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  if (compact && hours > 0) {
    return hours >= 100 ? `${hours}h` : `${hours}h${String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, "0")}m`;
  }
  return formatClock(totalSeconds, { hours: true });
}
