import { toEpochMs } from "@/lib/dates";

export type DataFreshnessState = "fresh" | "stale" | "error" | "unknown";

export interface FreshnessResult {
  ageMs: number | null;
  state: DataFreshnessState;
}

export function computeFreshness(
  value: unknown,
  options: {
    staleAfterMs?: number;
    hasError?: boolean;
    now?: number;
  } = {}
): FreshnessResult {
  if (options.hasError) {
    return { ageMs: null, state: "error" };
  }

  const epoch = toEpochMs(value);
  if (epoch === null) {
    return { ageMs: null, state: "unknown" };
  }

  const now = options.now ?? Date.now();
  const ageMs = Math.max(0, now - epoch);
  const staleAfterMs = options.staleAfterMs ?? 2 * 60 * 1000;

  return {
    ageMs,
    state: ageMs > staleAfterMs ? "stale" : "fresh",
  };
}
