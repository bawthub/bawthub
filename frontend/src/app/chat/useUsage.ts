"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { mergeRecentBalanceUpdates } from "./usage/balanceEvents";

/** One rolling-window limit within a subscription (mirror of the backend
 *  canonical `UsageLimit`). */
export interface UsageLimit {
  id: string;
  label: string;
  used_pct: number | null;
  /** Optional absolute values; credit_balance reports remaining in `limit` (no denominator). */
  used?: number | null;
  limit?: number | null;
  unit?: string | null;
  resets_at: number | null; // unix seconds
  window: string | null;
  severity: string | null; // "normal" | "critical" | ...
  active: boolean | null;
}

/** One provider/subscription's usage snapshot (mirror of `ProviderUsage`). */
export interface UsageSpend {
  today_usd: number;
  seven_day_usd: number;
  month_usd: number;
  source: "anthropic_reported" | "bawt_recorded_estimate";
}

export interface UsageBalance {
  /** A provider API reports only what is left; an anchor has an original amount. */
  amount_usd: number | null;
  remaining_usd: number;
  used_usd: number | null;
  as_of: number | null; // unix seconds for a manually anchored balance
  source: "bawt_recorded_estimate" | "provider_reported";
  updated_at?: number | null; // fractional unix seconds, for ordered SSE updates
  /** Anchored estimates only: counted turns with no recorded cost since the
   * anchor. They are not subtracted, so the remainder is an upper estimate. */
  unpriced_turns?: number;
}

export interface ProviderUsage {
  provider: string;
  display_name: string;
  backend: string | null;
  /** API credit is separate from subscription windows and optional spend diagnostics. */
  kind: "subscription_windows" | "balance" | "spend";
  /** Echoed by newer servers for a path/bot query; attests the resolved route. */
  access_path_key?: string | null;
  available: boolean;
  status: string; // ok | stale | unauthorized | rate_limited | not_implemented | error
  error: string | null;
  fetched_at: number | null;
  cached: boolean;
  limits: UsageLimit[];
  spend?: UsageSpend | null;
  balance?: UsageBalance | null;
  balance_supported?: boolean;
  /** A native provider credit may be readable but cannot be manually anchored. */
  manual_balance_supported?: boolean;
}

export function canSetManualBalance(report: ProviderUsage): boolean {
  return report.balance_supported === true && (report.manual_balance_supported === true ||
    // The earlier Anthropic spend service wrote this anchor through runtime settings.
    (report.manual_balance_supported == null && report.kind === "spend" && report.provider === "anthropic_api"));
}

/** Subscription windows are rate-limited; balances are live and never use
 * their two-minute cache. Neither path polls. Turn completion refreshes balances. */
export function usageQueryOptions(botId: string | null, provider: string | null = null, accessPath: string | null = null) {
  return {
    queryKey: ["provider-usage", provider ? "provider" : accessPath ? "path" : "bot", provider ?? accessPath ?? botId] as const,
    queryFn: () => fetchUsage(botId, provider, accessPath),
    enabled: botId != null || provider != null,
    // A bot/provider query can resolve to either kind. Cache only the actual
    // remote subscription windows; API balances are always fresh on mount.
    staleTime: (query: { state: { data?: ProviderUsage } }) =>
      query.state.data?.kind === "subscription_windows" ? 120_000 : 0,
    retry: false as const,
    refetchOnWindowFocus: false as const,
    refetchOnReconnect: false as const,
  };
}

const UNSUPPORTED_REPORT = "Usage report unavailable from this service version.";
const API_BALANCE_UPDATE = "API balance needs the llm-bawt update.";

// Existing subscription reports can be queried by explicit provider on older
// servers. API reports must instead resolve the frozen access path, not vendor.
const SUBSCRIPTION_PATH_PROVIDERS: Record<string, string> = {
  "anthropic-oauth": "claude",
  "openai-oauth": "openai_chatgpt",
  "zai-anthropic": "zai",
  "kimi-coding-chat": "kimi_coding",
};

/** TASK-3033: `anthropic-oauth-N` is Claude subscription N (`claude-N`). */
function subscriptionProvider(accessPath: string | null | undefined): string | undefined {
  if (!accessPath) return undefined;
  const extra = /^anthropic-oauth-([1-9][0-9]*)$/.exec(accessPath);
  return extra ? `claude-${extra[1]}` : SUBSCRIPTION_PATH_PROVIDERS[accessPath];
}

const BALANCE_PATH_PROVIDERS: Record<string, string> = {
  "anthropic-api": "anthropic_api",
  "moonshot-anthropic": "moonshot",
  "xai-chat": "xai",
  "xai-responses": "xai",
};

function unsupportedReport(accessPath: string | null): string {
  return accessPath && accessPath in BALANCE_PATH_PROVIDERS ? API_BALANCE_UPDATE : UNSUPPORTED_REPORT;
}

/** Cents of float slack between a provider's total, used and remaining. */
const BALANCE_TOLERANCE_USD = 0.01;

/** Provider-reported credit is either remaining-only, or a provider-reported
 * total and used that agree with remaining (OpenRouter /credits). Never accept
 * a deposit or debit filled from a limit or spend total: both are present
 * together, neither is negative and the sum reconciles. A provider may report
 * a real zero-credit account (0/0/0). */
export function validUsageBalance(value: unknown): value is UsageBalance {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const balance = value as Partial<UsageBalance>;
  const remaining = balance.remaining_usd;
  if (typeof remaining !== "number" || !Number.isFinite(remaining) ||
      (balance.source !== "provider_reported" && balance.source !== "bawt_recorded_estimate")) return false;
  const unpriced = balance.unpriced_turns;
  if (balance.source === "bawt_recorded_estimate") {
    if (unpriced != null && !(Number.isSafeInteger(unpriced) && unpriced >= 0)) return false;
    return Number.isFinite(balance.amount_usd) && Number.isFinite(balance.used_usd) && Number.isFinite(balance.as_of);
  }
  // The provider counts every charge itself; an uncounted-turn caveat is an anchor's.
  if (balance.as_of != null || (unpriced != null && unpriced !== 0)) return false;
  if (balance.amount_usd == null && balance.used_usd == null) return true;
  const amount = balance.amount_usd, used = balance.used_usd;
  return typeof amount === "number" && typeof used === "number" && Number.isFinite(amount) && Number.isFinite(used) &&
    amount >= 0 && used >= 0 && Math.abs(amount - used - remaining) <= BALANCE_TOLERANCE_USD;
}

/** "$58.46 left of $60" needs a provider-reported total; remaining-only has none. */
export function providerReportedTotal(balance: UsageBalance): number | null {
  return balance.source === "provider_reported" && balance.amount_usd != null ? balance.amount_usd : null;
}

/** Preserve old single-provider subscription reports only when the frozen path
 * names that exact provider. Never infer an API account from a Claude model or
 * accept an aggregate, including from a stale React Query cache. */
function normalizeUsageReport(value: unknown, accessPath: string | null, requestedProvider: string | null = null): ProviderUsage | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const report = value as Partial<ProviderUsage>;
  if (typeof report.provider !== "string" || typeof report.display_name !== "string" ||
      typeof report.available !== "boolean" || typeof report.status !== "string" ||
      !Array.isArray(report.limits) || (requestedProvider && report.provider !== requestedProvider)) return null;
  const subscription = subscriptionProvider(accessPath);
  const balanceProvider = accessPath ? BALANCE_PATH_PROVIDERS[accessPath] : undefined;
  if (report.balance != null && (report.balance_supported !== true || !validUsageBalance(report.balance))) return null;
  if (subscription) {
    if (report.provider !== subscription) return null;
    if (report.kind == null) return { ...report, kind: "subscription_windows" } as ProviderUsage;
    return report.kind === "subscription_windows" ? report as ProviderUsage : null;
  }
  if (accessPath && report.provider !== "unavailable") {
    if (balanceProvider ? report.provider !== balanceProvider : report.access_path_key !== accessPath) return null;
    // Older API providers may report a spend total or credit as an unlabelled
    // limit. That isn't a usable balance. Only the prior anchored Anthropic
    // response has a deliberate compatibility path.
    if (report.kind !== "balance" && !(accessPath === "anthropic-api" && report.kind === "spend")) return null;
    if (report.balance_supported !== true) return null;
  }
  return report.kind === "balance" || report.kind === "spend" || report.kind === "subscription_windows"
    ? report as ProviderUsage : null;
}

async function fetchUsage(botId: string | null, provider: string | null, accessPath: string | null, force = false): Promise<ProviderUsage> {
  const mappedProvider = subscriptionProvider(accessPath);
  const q = provider || mappedProvider
    ? new URLSearchParams({ provider: provider ?? mappedProvider! })
    : accessPath ? new URLSearchParams({ access_path: accessPath })
      : new URLSearchParams({ bot_id: botId ?? "" });
  if (force) q.set("force", "true");
  const res = await fetch(`/api/chat/proxy/v1/usage?${q.toString()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`usage request failed (${res.status})`);
  const payload: unknown = await res.json();
  const report = normalizeUsageReport(payload, accessPath, provider);
  if (!report) throw new Error(unsupportedReport(accessPath));
  return report;
}

export function fetchUsageForAccessPath(accessPath: string): Promise<ProviderUsage> {
  return fetchUsage(null, null, accessPath, true);
}

export function useUsage(botId: string | null, provider: string | null = null, accessPath: string | null = null) {
  const client = useQueryClient();
  const options = usageQueryOptions(botId, provider, accessPath);
  const query = useQuery(options);
  const report = normalizeUsageReport(query.data, accessPath, provider);
  // An in-flight query can resolve after turn_complete. Keep its older account
  // snapshot from undoing the pushed balance in the chip or details panel.
  const data = report ? mergeRecentBalanceUpdates(report) : null;
  return {
    data,
    loading: query.isFetching,
    error: query.error?.message ?? (query.data != null && data == null ? unsupportedReport(accessPath) : null),
    refresh: async ({ afterWrite = false }: { afterWrite?: boolean } = {}): Promise<ProviderUsage | null> => {
      if (!botId && !provider) return null;
      // A balance write must not deduplicate onto a pre-write GET. Unlike a
      // completion event, it immediately starts a replacement fetch.
      if (afterWrite) await client.cancelQueries({ queryKey: options.queryKey });
      // fetchQuery writes through to every consumer; callers may tell a saved
      // form whether the new credit was actually fetched. Ordinary refresh
      // buttons can ignore a null result without unhandled rejections.
      return client.fetchQuery({
        ...options,
        staleTime: 0,
        queryFn: () => fetchUsage(botId, provider, accessPath, true),
      }).catch(() => null);
    },
  };
}
