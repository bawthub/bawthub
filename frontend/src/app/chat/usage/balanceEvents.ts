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

/** Reject malformed and out-of-order completion payloads before touching UI. */
export function mergeProviderBalance(snapshot: ProviderUsage, update: BalanceUpdate): ProviderUsage {
  if (snapshot.provider !== update.provider ||
      (snapshot.kind !== "balance" && snapshot.kind !== "spend") ||
      !validBalanceUpdate(update) || update.refresh) return snapshot;
  const prior = snapshot.balance?.updated_at ??
    (snapshot.balance?.source === "bawt_recorded_estimate" ? snapshot.balance.as_of : null) ??
    snapshot.fetched_at ?? 0;
  if (prior > update.updated_at) return snapshot;
  return {
    ...snapshot,
    balance: update.balance == null ? null : { ...update.balance, updated_at: update.updated_at },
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

/** `provider_usage` frame: the report the server just read for an access path. */
export interface ProviderUsagePush {
  access_path_key: string;
  report: unknown;
}

/** Write a pushed report into every cached view of that provider (TASK-3179):
 * new subscription windows, a provider-reported credit, a background charge
 * or another window's manual balance arrive here instead of a refetch. A
 * balance also goes through the ordered update path, so an older push never
 * replaces a newer turn_complete balance. */
export function applyPushedUsage(client: QueryClient, push: ProviderUsagePush | null | undefined): boolean {
  const path = push?.access_path_key;
  if (typeof path !== "string" || !path) return false;
  // The server names the path on the frame and leaves the report's own null.
  const raw = push?.report as Partial<ProviderUsage> | null | undefined;
  const report = normalizeUsageReport(
    raw && typeof raw === "object" && raw.access_path_key == null ? { ...raw, access_path_key: path } : raw, path);
  if (!report || report.provider === "unavailable") return false;
  // Pushes can overlap or replay, and the cache never goes stale on its own:
  // a report read before the cached one never replaces it.
  const older = (old: ProviderUsage | undefined) =>
    !!old && (old.fetched_at ?? 0) > (report.fetched_at ?? 0);
  client.setQueryData<ProviderUsage>(usageQueryOptions(null, null, path).queryKey, (old) =>
    older(old) ? old : report);
  client.setQueriesData<ProviderUsage>({ queryKey: ["provider-usage"] }, (old) =>
    old && old !== report && old.provider === report.provider && old.kind === report.kind && !older(old)
      ? { ...report, access_path_key: old.access_path_key ?? null } : old);
  if ((report.kind === "balance" || report.kind === "spend") && report.balance_supported === true) {
    applyBalanceUpdate(client, {
      provider: report.provider, access_path_key: path, balance: report.balance ?? null,
      updated_at: report.balance?.updated_at ?? report.fetched_at ?? Date.now() / 1000,
    });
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
