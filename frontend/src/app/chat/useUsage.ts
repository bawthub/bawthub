"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { splitNumbered, type ProviderKey } from "@/app/providers/useProviders";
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
  /** The dated credits this balance is made of; soonest-ending is spent first. */
  credits?: UsageCredit[];
  /** Anchored estimates only. An edit sends it back, and is refused if the balance changed since. */
  version?: string | null;
}

export interface UsageCredit {
  amount_usd: number;
  /** What is left of it; 0 once it has expired. */
  remaining_usd: number;
  expires_at: number | null; // unix seconds
}

export interface ProviderUsage {
  provider: string;
  display_name: string;
  /** Which of the provider's API keys this report is about. */
  key?: ProviderKey | null;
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
  /** Server time that orders this balance, or its absence, against other changes (fractional unix seconds). */
  balance_updated_at?: number | null;
  balance_supported?: boolean;
  /** A native provider credit may be readable but cannot be manually anchored. */
  manual_balance_supported?: boolean;
}

/** "Anthropic API", or "Anthropic API · Work" once the account's key has a name of its own. */
export function reportName(report: ProviderUsage): string {
  const { key } = report;
  return key && (key.number > 1 || key.name !== `Account ${key.number}`) ? `${report.display_name} · ${key.name}` : report.display_name;
}

export function canSetManualBalance(report: ProviderUsage): boolean {
  return report.balance_supported === true && report.manual_balance_supported === true;
}

/** The provider tells us its credit itself, so there is nothing to enter, only to refresh. */
export function reportsOwnBalance(report: ProviderUsage): boolean {
  return report.balance?.source === "provider_reported" ||
    (report.balance_supported === true && report.manual_balance_supported === false);
}

/** The server leaves an account's credit out for someone who isn't an admin. For an admin a missing one is a failure, or not entered yet. */
export function balanceWithheld(report: ProviderUsage, isAdmin: boolean): boolean {
  return !isAdmin && report.status === "ok" && !report.error && !report.balance;
}

/** Streaming first (TASK-3179): a report is read once, then kept current by
 * the app stream (turn_complete.balance_update and provider_usage pushes).
 * A mount never refetches; app:resync and the refresh button do. */
const fetchedAt = (data: unknown): number =>
  data && typeof data === "object" && typeof (data as { fetched_at?: unknown }).fetched_at === "number"
    ? (data as { fetched_at: number }).fetched_at : 0;

/** A read that resolves after a newer streamed report (a resync racing a
 * provider_usage push) never rolls the cache back: the newer one stays. */
export function keepNewerUsage(oldData: unknown, newData: unknown): unknown {
  return oldData != null && fetchedAt(oldData) > fetchedAt(newData) ? oldData : newData;
}

export function usageQueryOptions(botId: string | null, provider: string | null = null, accessPath: string | null = null) {
  return {
    queryKey: ["provider-usage", provider ? "provider" : accessPath ? "path" : "bot", provider ?? accessPath ?? botId] as const,
    queryFn: () => fetchUsage(botId, provider, accessPath),
    enabled: botId != null || provider != null,
    staleTime: Infinity,
    structuralSharing: keepNewerUsage,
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

/** The usage report of an access path; account or key N reports as `<provider>-N`. */
function reportProvider(paths: Record<string, string>, accessPath: string | null | undefined): string | undefined {
  const { base, number } = splitNumbered(accessPath ?? "");
  const provider = paths[base];
  return provider && number > 1 ? `${provider}-${number}` : provider;
}

const subscriptionProvider = (accessPath: string | null | undefined) => reportProvider(SUBSCRIPTION_PATH_PROVIDERS, accessPath);

const BALANCE_PATH_PROVIDERS: Record<string, string> = {
  "anthropic-api": "anthropic_api",
  "moonshot-anthropic": "moonshot",
  "xai-chat": "xai",
  "xai-responses": "xai",
};

function unsupportedReport(accessPath: string | null): string {
  return reportProvider(BALANCE_PATH_PROVIDERS, accessPath) ? API_BALANCE_UPDATE : UNSUPPORTED_REPORT;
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
export function normalizeUsageReport(value: unknown, accessPath: string | null, requestedProvider: string | null = null): ProviderUsage | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const report = value as Partial<ProviderUsage>;
  if (typeof report.provider !== "string" || typeof report.display_name !== "string" ||
      typeof report.available !== "boolean" || typeof report.status !== "string" ||
      !Array.isArray(report.limits) || (requestedProvider && report.provider !== requestedProvider)) return null;
  const subscription = subscriptionProvider(accessPath);
  const balanceProvider = reportProvider(BALANCE_PATH_PROVIDERS, accessPath);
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
    if (report.kind !== "balance" && !(splitNumbered(accessPath).base === "anthropic-api" && report.kind === "spend")) return null;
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

export function useUsage(
  botId: string | null, provider: string | null = null, accessPath: string | null = null,
  /** `read: false`: show only what the cache and stream pushes hold (TASK-3179). */
  { read = true }: { read?: boolean } = {},
) {
  const client = useQueryClient();
  const base = usageQueryOptions(botId, provider, accessPath);
  const options = { ...base, enabled: base.enabled && read };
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
