import type { QueryClient } from "@tanstack/react-query";
import { validUsageBalance, type ProviderUsage, type UsageBalance } from "../useUsage";
import type { TurnCompleteEvent } from "../unifiedEventTypes";

export type BalanceUpdate = NonNullable<TurnCompleteEvent["balance_update"]>;
export const BALANCE_CHANGED_EVENT = "app:provider-balance";
export const BALANCE_SAVED_EVENT = "app:provider-balance-saved";
export const BALANCE_UPDATE_EVENT = "app:usage-balance-update";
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
  window.dispatchEvent(new CustomEvent<BalanceUpdate>(BALANCE_CHANGED_EVENT, { detail: update }));
  return true;
}

/** A native credit endpoint is fetched only after this provider completes a
 * turn, not on a timer. Coalesce bursts across bots and refresh all mounted
 * views from the one authoritative path query. */
export async function refreshBalanceProvider(
  client: QueryClient, update: BalanceUpdate, fetchReport: (path: string) => Promise<ProviderUsage>,
): Promise<void> {
  const report = await fetchReport(update.access_path_key);
  if (report.provider !== update.provider || report.kind !== "balance" ||
      (report.access_path_key != null && report.access_path_key !== update.access_path_key) ||
      report.balance_supported !== true || (report.balance && !validUsageBalance(report.balance))) return;
  const version = report.balance?.updated_at ?? report.fetched_at ?? update.updated_at;
  const previous = latest.get(update.provider);
  if (previous && previous.updated_at > version) return;
  const fresh: BalanceUpdate = { ...update, balance: report.balance ?? null, updated_at: version, refresh: false };
  latest.set(update.provider, fresh);
  client.setQueriesData<ProviderUsage>({ queryKey: ["provider-usage"] }, (old) =>
    old?.provider === report.provider && (old.kind === "balance" || old.kind === "spend")
      ? mergeProviderBalance(report, fresh) : old);
  window.dispatchEvent(new CustomEvent<BalanceUpdate>(BALANCE_CHANGED_EVENT, { detail: fresh }));
}

/** Completion accounting is independent of the chat projection and its
 * duplicate-turn guard (a local HTTP stream may finish first). */
export function publishBalanceUpdate(update: unknown): void {
  if (validBalanceUpdate(update)) {
    window.dispatchEvent(new CustomEvent<BalanceUpdate>(BALANCE_UPDATE_EVENT, { detail: update }));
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
