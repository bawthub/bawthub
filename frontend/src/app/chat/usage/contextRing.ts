import type { TokenUsage } from "../messageTypes";
import { formatCompactContext } from "../composerStatusFormat";
import { contextTokens, isEstimatedContext, normalizeContextUsage } from "./contextUsage";

export type ContextRingTone = "cyan" | "amber" | "red";

export interface ContextRingState {
  tokens: number;
  estimated: boolean;
  /** The bot's context window for this turn, as the backend reported it. */
  limit: number | null;
  /** Share of the limit in use, 0-100; null when the limit is unknown. */
  pct: number | null;
  /** Auto-compact trigger in tokens when the turn reported one. */
  compactAt: number | null;
  tone: ContextRingTone;
}

/**
 * TASK-3130: the composer ring. The limit is the turn's reported
 * `context_window` and the summarising point its `auto_compact_threshold`
 * (both from the bot's real runtime config); nothing is assumed.
 * Cyan below 70%, amber from 70%, red within 10% of the summarising point
 * (or from 90% of the window when no trigger is reported).
 */
export function contextRingState(raw: TokenUsage): ContextRingState {
  const usage = normalizeContextUsage(raw);
  const tokens = contextTokens(usage);
  const limit = usage.context_window && usage.context_window > 0 ? usage.context_window : null;
  const reported = typeof raw.auto_compact_threshold === "number" && raw.auto_compact_threshold > 0
    ? raw.auto_compact_threshold : null;
  // Older snapshots may carry the trigger as a percentage of the window.
  const compactAt = reported == null ? null
    : reported <= 100 ? (limit ? Math.round((reported / 100) * limit) : null)
    : reported;
  const pct = limit ? Math.min(100, (tokens / limit) * 100) : null;
  const nearCompaction = compactAt != null ? tokens >= compactAt * 0.9 : pct != null && pct >= 90;
  const tone: ContextRingTone = nearCompaction ? "red" : pct != null && pct >= 70 ? "amber" : "cyan";
  return { tokens, estimated: isEstimatedContext(usage), limit, pct, compactAt, tone };
}

/**
 * The popover's summarising line, e.g. "Older messages get summarised at 840k (80%)."
 * Null when the turn reported no trigger: only agent (Claude Code) turns carry
 * `auto_compact_threshold`; other bots summarise history in the background.
 */
export function compactionLine(ring: Pick<ContextRingState, "compactAt" | "limit">): string | null {
  if (ring.compactAt == null) return null;
  const pct = ring.limit ? ` (${Math.round((ring.compactAt / ring.limit) * 100)}%)` : "";
  return `Older messages get summarised at ${formatCompactContext(ring.compactAt)}${pct}.`;
}
