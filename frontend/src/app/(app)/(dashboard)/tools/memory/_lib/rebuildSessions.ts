// The rebuild "sessions" box is free text where 0 means ALL sessions. Anything
// that isn't a plain non-negative integer must be rejected, not coerced to 0.
export function parseRebuildSessions(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return 0;
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) ? n : null;
}
