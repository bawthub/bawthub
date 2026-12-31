import type { TokenUsage } from "../useChatStore";
import type { TurnRequestTotals } from "../messageTypes";
import type { LiveTurnUsage } from "./liveTurnUsage";
import { parsePromptCache } from "./promptCache";
import { parseCompactions } from "../status/inlineCompaction";

interface TurnUsagePayload {
  turn_id?: unknown;
  trigger_message_id?: unknown;
  bot_id?: unknown;
  model?: unknown;
  token_usage?: unknown;
  ts?: unknown;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function parseTurnRequestTotals(value: unknown): TurnRequestTotals | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const requests = finiteNumber(raw.requests);
  const input = finiteNumber(raw.input_tokens);
  const cacheRead = finiteNumber(raw.cache_read_tokens);
  const cacheCreation = finiteNumber(raw.cache_creation_tokens);
  if (requests === null || requests < 1 || input === null || cacheRead === null || cacheCreation === null) return null;
  const withCache = finiteNumber(raw.requests_with_cache_read);
  return {
    requests, input_tokens: input, cache_read_tokens: cacheRead, cache_creation_tokens: cacheCreation,
    ...(withCache !== null ? { requests_with_cache_read: withCache } : {}),
  };
}

/** Status of usage that carries turn totals only: the turn ended (cancel/error)
 *  before any final-request usage, so the context size stays unknown. */
export const TOTALS_ONLY_STATUS = "totals_only";

export function totalsOnlyUsage(totals: TurnRequestTotals): TokenUsage {
  return {
    input_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 0,
    usage_status: TOTALS_ONLY_STATUS, turn_request_totals: totals,
  };
}

export function parseUsageWithoutIteration(value: unknown): TokenUsage | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const totals = parseTurnRequestTotals(raw.turn_request_totals);
  const cache = parsePromptCache(raw.prompt_cache);
  const compactions = parseCompactions(raw.compactions);
  if (!totals && !cache && !compactions) return null;
  return {
    ...(totals ? totalsOnlyUsage(totals) : {
      input_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 0,
      usage_status: TOTALS_ONLY_STATUS,
    }),
    ...(cache ? { prompt_cache: raw.prompt_cache } : {}),
    ...(compactions ? { compactions } : {}),
  };
}

function parseRouteSwitch(value: unknown): Pick<TokenUsage, "route_switch"> {
  const raw = value as { at_ms?: unknown; from?: unknown; to?: unknown } | null | undefined;
  return raw && finiteNumber(raw.at_ms) !== null && raw.from && typeof raw.from === "object"
    && raw.to && typeof raw.to === "object" ? { route_switch: raw as TokenUsage["route_switch"] } : {};
}

function parseTokenUsage(value: unknown): TokenUsage | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const input = finiteNumber(raw.input_tokens);
  const cacheRead = finiteNumber(raw.cache_read_tokens);
  const cacheCreation = finiteNumber(raw.cache_creation_tokens);
  const totals = parseTurnRequestTotals(raw.turn_request_totals);
  const compactions = parseCompactions(raw.compactions);
  const output = finiteNumber(raw.output_tokens);
  if (input === null || cacheRead === null || cacheCreation === null || output === null) {
    return parseUsageWithoutIteration(raw);
  }
  return {
    input_tokens: input,
    cache_read_tokens: cacheRead,
    cache_creation_tokens: cacheCreation,
    output_tokens: output,
    resident_tokens: finiteNumber(raw.resident_tokens) ?? undefined,
    ...(typeof raw.resident_source === "string" ? { resident_source: raw.resident_source } : {}),
    ...(raw.context_breakdown != null ? { context_breakdown: raw.context_breakdown } : {}),
    ...(raw.prompt_cache != null ? { prompt_cache: raw.prompt_cache } : {}),
    ...(typeof raw.context_breakdown_status === "string" ? { context_breakdown_status: raw.context_breakdown_status } : {}),
    ...(typeof raw.context_action === "string" ? { context_action: raw.context_action } : {}),
    ...(raw.context_action_outcome === "success" || raw.context_action_outcome === "failed"
      ? { context_action_outcome: raw.context_action_outcome } : {}),
    ...(finiteNumber(raw.context_action_percent) != null
      ? { context_action_percent: finiteNumber(raw.context_action_percent)! } : {}),
    ...(typeof raw.context_action_reason === "string" ? { context_action_reason: raw.context_action_reason } : {}),
    context_window: finiteNumber(raw.context_window),
    ...(finiteNumber(raw.auto_compact_threshold) != null
      ? { auto_compact_threshold: finiteNumber(raw.auto_compact_threshold) } : {}),
    max_output_tokens: finiteNumber(raw.max_output_tokens),
    total_cost_usd: finiteNumber(raw.total_cost_usd),
    ...(["billed", "notional", "none", "unknown"].includes(String(raw.cost_kind))
      ? { cost_kind: raw.cost_kind as TokenUsage["cost_kind"] } : {}),
    ...(typeof raw.cost_source === "string" ? { cost_source: raw.cost_source } : {}),
    ...(raw.access_path && typeof raw.access_path === "object"
      && typeof (raw.access_path as Record<string, unknown>).key === "string"
      && typeof (raw.access_path as Record<string, unknown>).vendor === "string"
      && typeof (raw.access_path as Record<string, unknown>).protocol === "string"
      ? { access_path: raw.access_path as TokenUsage["access_path"] } : {}),
    ...parseRouteSwitch(raw.route_switch),
    usage_status: typeof raw.usage_status === "string" ? raw.usage_status : "partial",
    ...(totals ? { turn_request_totals: totals } : {}),
    ...(compactions ? { compactions } : {}),
  };
}

export function parseTurnUsageEvent(
  payload: TurnUsagePayload,
  fallbackBotId?: string,
  fallbackUserMessageId?: string,
): LiveTurnUsage | null {
  const turnId = typeof payload.turn_id === "string" ? payload.turn_id : "";
  const botId = typeof payload.bot_id === "string" ? payload.bot_id : (fallbackBotId ?? "");
  const usage = parseTokenUsage(payload.token_usage);
  if (!turnId || !botId || !usage) return null;
  const ts = finiteNumber(payload.ts);
  return {
    botId,
    turnId,
    userMessageId:
      typeof payload.trigger_message_id === "string"
        ? payload.trigger_message_id
        : (fallbackUserMessageId ?? null),
    model: typeof payload.model === "string" ? payload.model : null,
    usage,
    updatedAt: ts !== null ? ts * 1000 : Date.now(),
  };
}
