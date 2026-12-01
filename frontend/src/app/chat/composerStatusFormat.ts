/** Five-character faces fit the single recovered composer button (36px). */
export function formatCompactContext(tokens: number): string {
  if (tokens >= 999_500) return `${(tokens / 1_000_000).toFixed(tokens >= 10_000_000 ? 0 : 2)}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
  return String(tokens);
}

export function formatTurnElapsed(elapsedMs: number, compact = false): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (compact && hours > 0) {
    return hours >= 100 ? `${hours}h` : `${hours}h${String(minutes).padStart(2, "0")}m`;
  }
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${minutes}:${String(seconds).padStart(2, "0")}`;
}
