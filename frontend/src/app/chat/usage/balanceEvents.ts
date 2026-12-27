import type { QueryClient } from "@tanstack/react-query";
import { normalizeUsageReport, usageQueryOptions, validUsageBalance, type ProviderUsage, type UsageBalance } from "../useUsage";
import type { TurnCompleteEvent } from "../unifiedEventTypes";
import { emitAppEvent } from "@/lib/appEvents";

export type BalanceUpdate = NonNullable<TurnCompleteEvent["balance_update"]>;
const latest = new Map<string, BalanceUpdate>();

/** A user-saved anchor or deletion supersedes any previously pushed turn. */
export function forgetRecentBalanceUpdate(provider: string): void {
  latest.delete(provider);
}

export function mergeRecentBalanceUpdates(report: ProviderUsage): ProviderUsage {
  const update = latest.get(report.provider);
  return update ? mergeProviderBalance(report, update) : report;
}

/** When a report's balance, or its absence, was last changed. */
const balanceTime = (report: ProviderUsage): number =>
  report.balance?.updated_at ??
  (report.balance?.source === "bawt_recorded_estimate" ? report.balance.as_of : null) ??
  report.balance_updated_at ?? report.fetched_at ?? 0;

/** Reject malformed and out-of-order completion payloads before touching UI. */
export function mergeProviderBalance(snapshot: ProviderUsage, update: BalanceUpdate): ProviderUsage {
  if (snapshot.provider !== update.provider ||
      (snapshot.kind !== "balance" && snapshot.kind !== "spend") ||
      !validBalanceUpdate(update) || update.refresh) return snapshot;
  if (balanceTime(snapshot) > update.updated_at) return snapshot;
  return {
    ...snapshot,
    balance: update.balance == null ? null : { ...update.balance, updated_at: update.updated_at },
    balance_updated_at: update.updated_at,
    fetched_at: Math.max(snapshot.fetched_at ?? 0, Math.floor(update.updated_at)),
    cached: false,
  };
}

export function applyBalanceUpdate(client: QueryClient, update: BalanceUpdate): boolean {
  if (!validBalanceUpdate(update) || update.refresh) return false;
  const previous = latest.get(update.provider);
  if (previous && previous.updated_at > update.updated_at) return false;
  latest.set(update.provider, update);
  client.setQueriesData<ProviderUsage>({ queryKey: ["provider-usage"] }, (old) =>
    old ? mergeProviderBalance(old, update) : old);
  emitAppEvent("app:provider-balance", update);
  return true;
}

/** A report's balance, set or not, as an ordered update. */
function reportedBalance(report: ProviderUsage, path: string): BalanceUpdate {
  return {
    provider: report.provider, access_path_key: path, balance: report.balance ?? null,
    updated_at: report.balance?.updated_at ?? report.balance_updated_at ?? report.fetched_at ?? Date.now() / 1000,
  };
}

/** The server's reply to a manual save or clear. It goes through the same order
 * as pushes, so a slow reply never replaces a newer balance. A reply with no
 * report only drops the earlier update, for the caller's own refresh. */
export function applySavedBalance(client: QueryClient, provider: string, reply: unknown): void {
  const report = normalizeUsageReport(reply, null, provider);
  if (report) applyBalanceUpdate(client, reportedBalance(report, report.access_path_key || provider));
  else forgetRecentBalanceUpdate(provider);
}

/** `provider_usage` frame: the report the server just read for an access path. */
export interface ProviderUsagePush {
  access_path_key: string;
  report: unknown;
}

/** The validated report in a `provider_usage` frame; null when it has none. */
export function pushedReport(push: ProviderUsagePush | null | undefined): ProviderUsage | null {
  const path = push?.access_path_key;
  if (typeof path !== "string" || !path) return null;
  // The server names the path on the frame and leaves the report's own null.
  const raw = push?.report as Partial<ProviderUsage> | null | undefined;
  const report = normalizeUsageReport(
    raw && typeof raw === "object" && raw.access_path_key == null ? { ...raw, access_path_key: path } : raw, path);
  return report && report.provider !== "unavailable" ? report : null;
}

/** Pushes can overlap or replay, and a view never goes stale on its own: a
 * report read before the shown one never replaces it. */
const olderThan = (old: ProviderUsage | undefined, report: ProviderUsage) =>
  !!old && (old.fetched_at ?? 0) > (report.fetched_at ?? 0);

/** What a view of `old` shows once `report` was pushed. The balance is ordered
 * by its own time: a report read later, or in the same second, can still carry
 * an older one. */
export function mergePushedReport(old: ProviderUsage, report: ProviderUsage): ProviderUsage {
  if (old === report || old.provider !== report.provider || old.kind !== report.kind || olderThan(old, report)) return old;
  const keepsBalance = (old.kind === "balance" || old.kind === "spend") && balanceTime(old) > balanceTime(report);
  return {
    ...report, access_path_key: old.access_path_key ?? null,
    ...(keepsBalance ? { balance: old.balance, balance_updated_at: old.balance_updated_at } : {}),
  };
}

/** Write a pushed report into every cached view of that provider (TASK-3179):
 * new subscription windows, a provider-reported credit, a background charge
 * or another window's manual balance arrive here instead of a refetch. A
 * balance also goes through the ordered update path, so an older push never
 * replaces a newer turn_complete balance. */
export function applyPushedUsage(client: QueryClient, push: ProviderUsagePush | null | undefined): boolean {
  const pushed = pushedReport(push);
  if (!push || !pushed) return false;
  const path = push.access_path_key;
  // A view with nothing cached yet starts from the newest balance too.
  const report = mergeRecentBalanceUpdates(pushed);
  client.setQueryData<ProviderUsage>(usageQueryOptions(null, null, path).queryKey, (old) =>
    old?.provider === report.provider && old.kind === report.kind ? mergePushedReport(old, report)
      : olderThan(old, report) ? old : report);
  client.setQueriesData<ProviderUsage>({ queryKey: ["provider-usage"] }, (old) =>
    old ? mergePushedReport(old, report) : old);
  if ((report.kind === "balance" || report.kind === "spend") && report.balance_supported === true) {
    applyBalanceUpdate(client, reportedBalance(report, path));
  }
  return true;
}

/** Completion accounting is independent of the chat projection and its
 * duplicate-turn guard (a local HTTP stream may finish first). */
export function publishBalanceUpdate(update: unknown): void {
  if (validBalanceUpdate(update)) {
    emitAppEvent("app:usage-balance-update", update);
  }
}

/** Old servers omit balance_update entirely; never infer credit from spend. */
export function validBalanceUpdate(update: unknown): update is BalanceUpdate {
  if (!update || typeof update !== "object" || Array.isArray(update)) return false;
  const value = update as Partial<BalanceUpdate>;
  return typeof value.provider === "string" && !!value.provider &&
    typeof value.access_path_key === "string" && !!value.access_path_key &&
    typeof value.updated_at === "number" && Number.isFinite(value.updated_at) &&
    (value.refresh === undefined || typeof value.refresh === "boolean") &&
    (value.refresh === true
      ? value.balance == null || validUsageBalance(value.balance)
      : Object.hasOwn(value, "balance") && (value.balance === null || validUsageBalance(value.balance)));
}

export type { UsageBalance };
