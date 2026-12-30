import type { ProviderUsage } from "@/app/chat/useUsage";

export interface AllUsage {
  fetched_at: number;
  providers: ProviderUsage[];
}

const KEY = "bawthub:quota-summary:v3"; // only remote subscription windows; balances are live

export const USAGE_REFRESH_MS = 120_000;

// The last full reading, balances included, for as long as this tab lives.
let lastReading: AllUsage | null = null;
export const rememberUsage = (data: AllUsage): void => { lastReading = data; };
export const lastKnownUsage = (): AllUsage | null => lastReading;

/** Persist only displayed canonical fields, never provider-native raw/debug payloads. */
export function stripUsageForStorage(data: AllUsage): AllUsage {
  return {
    fetched_at: data.fetched_at,
    providers: data.providers.filter((provider) => provider.kind === "subscription_windows").map((provider) => ({
      provider: provider.provider,
      display_name: provider.display_name,
      backend: provider.backend,
      kind: provider.kind,
      available: provider.available,
      status: provider.status,
      error: provider.error,
      fetched_at: provider.fetched_at,
      cached: provider.cached,
      limits: provider.limits.map((limit) => ({
        id: limit.id, label: limit.label, used_pct: limit.used_pct,
        used: limit.used, limit: limit.limit, unit: limit.unit,
        resets_at: limit.resets_at, window: limit.window,
        severity: limit.severity, active: limit.active,
      })),
    })),
  };
}

export function readCachedUsage(): { data: AllUsage; storedAt: number } | null {
  try {
    const value = localStorage.getItem(KEY);
    if (!value) return null;
    const parsed = JSON.parse(value);
    if (!Number.isFinite(parsed?.storedAt) || parsed.storedAt > Date.now()
      || Date.now() - parsed.storedAt > USAGE_REFRESH_MS
      || !Array.isArray(parsed?.data?.providers)
      || !parsed.data.providers.every((provider: ProviderUsage) =>
        typeof provider?.provider === "string" && typeof provider?.display_name === "string"
        && provider?.kind === "subscription_windows"
        && provider.balance == null && provider.spend == null
        && typeof provider?.status === "string" && Array.isArray(provider?.limits)
        && provider.limits.every((limit) => typeof limit?.id === "string" && typeof limit?.label === "string"))) return null;
    return { data: parsed.data as AllUsage, storedAt: parsed.storedAt };
  } catch {
    return null;
  }
}

export function writeCachedUsage(data: AllUsage): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ storedAt: Date.now(), data: stripUsageForStorage(data) }));
  } catch {
    // Storage may be disabled or full; the live snapshot still renders.
  }
}
