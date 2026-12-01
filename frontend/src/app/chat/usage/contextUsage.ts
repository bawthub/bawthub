import type { TokenUsage } from "../messageTypes";
import { nativeContextTotal } from "./contextBreakdown";

/** Compact token count for chat usage surfaces: "131", "88.9k", "1.20M". */
export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return `${n}`;
}

/** The turn's reasoning share of output, clamped to 0..output; null when unreported. */
export function reasoningShare(u: TokenUsage): { tokens: number; pct: number; exact: boolean } | null {
  const raw = u.reasoning_tokens;
  const out = u.output_tokens;
  if (typeof raw !== "number" || !Number.isFinite(raw) || !(out > 0)) return null;
  const tokens = Math.min(Math.max(Math.round(raw), 0), out);
  return { tokens, pct: (tokens / out) * 100, exact: u.reasoning_source === "exact" };
}

/** Resident prompt tokens, using the bridge's measured headline when available. */
export function contextTokens(u: TokenUsage): number {
  const native = nativeContextTotal(u);
  if (native != null) return native;
  // Proxy category counts use the CLI's estimate, while the final iteration's
  // upstream usage is the authoritative resident prompt measurement.
  if (u.resident_source === "final_iteration_total_input" &&
      typeof u.resident_tokens === "number" && Number.isSafeInteger(u.resident_tokens) && u.resident_tokens > 0) {
    return u.resident_tokens;
  }
  return u.input_tokens + u.cache_read_tokens + u.cache_creation_tokens;
}

/** Share of the model's context window this turn filled, or null when the
 *  window is unknown. The reset-the-session signal. */
export function contextPercent(u: TokenUsage): number | null {
  const ctx = u.context_window || 0;
  return ctx > 0 ? (contextTokens(u) / ctx) * 100 : null;
}

/** Text tone for a context fill: calm until it's worth thinking about a reset. */
export function contextFillTone(pct: number | null): string {
  if (pct == null || pct < 60) return "text-white/45";
  if (pct < 80) return "text-amber-300/90";
  return "text-red-300/90";
}

/** Share of this turn's context served from the prompt cache, or null. */
export function cacheHitPercent(u: TokenUsage): number | null {
  const total = u.input_tokens + u.cache_read_tokens + u.cache_creation_tokens;
  return total > 0 ? (u.cache_read_tokens / total) * 100 : null;
}

/** A reset seed is a character-based estimate, not a provider usage report. */
export function isEstimatedContext(u: TokenUsage): boolean {
  return u.usage_status === "estimated" || u.resident_source === "session_seed_char_estimate";
}

export function isMeasuredContext(u: TokenUsage): boolean {
  return !isEstimatedContext(u) && u.usage_status !== "reset" && contextTokens(u) > 0;
}

export function contextUsageLabel(u: TokenUsage): string {
  if (isEstimatedContext(u)) return u.resident_source === "session_skills_estimate"
    ? "Session skills (estimate)" : "Restored context (estimate)";
  if (u.usage_status === "reset") return "New session";
  if (u.usage_status === "totals_only") return "Context unavailable";
  return u.usage_status === "partial" ? "Latest measured context" : "Context this turn";
}

/** Drop impossible input counts (summed across iterations past the window) so
 *  the context figure and cost estimate never overstate a single prompt. */
export function normalizeContextUsage(u: TokenUsage): TokenUsage {
  const ctx = u.context_window || 0;
  // The CLI's native headline is independent of provider iteration counters;
  // keep the existing impossible-counter clamp for rows and cost estimates.
  const total = u.input_tokens + u.cache_read_tokens + u.cache_creation_tokens;
  if (ctx <= 0 || total <= 0) return u;
  if (total <= Math.max(ctx + 4096, Math.floor(ctx * 1.05))) return u;
  return {
    ...u,
    input_tokens: 0,
    cache_read_tokens: 0,
    cache_creation_tokens: 0,
  };
}
