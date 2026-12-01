export function parseContextWindow(value: string | number): number | null {
  const raw = typeof value === "string" ? value.trim() : value;
  if (raw === "") return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/** Bounds the Claude CLI accepts for CLAUDE_CODE_AUTO_COMPACT_WINDOW. */
export const COMPACT_THRESHOLD_MIN = 100_000;
export const COMPACT_THRESHOLD_MAX = 1_000_000;

/**
 * Parse the per-model compact threshold. Blank = inherit the global setting
 * (`null`); an out-of-range or non-integer value is `undefined` (invalid).
 */
export function parseCompactThreshold(value: string): number | null | undefined {
  const raw = value.trim();
  if (raw === "") return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= COMPACT_THRESHOLD_MIN && parsed <= COMPACT_THRESHOLD_MAX
    ? parsed
    : undefined;
}

/**
 * Parse the per-model long-context pricing threshold (input tokens). Blank =
 * the server default (`null`), `0` = no warning; negative or non-integer is
 * `undefined` (invalid).
 */
export function parsePricingThreshold(value: string): number | null | undefined {
  const raw = value.trim();
  if (raw === "") return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}
