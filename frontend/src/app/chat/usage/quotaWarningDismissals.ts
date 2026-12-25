import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { useAppStore } from "@/app/useAppStore";
import { usePreferences } from "@/lib/preferences";
import type { ProviderUsage } from "../useUsage";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

export type QuotaWarningDismissal = { user: string; provider: string; condition: string };

/** The API has no unpriced-turn IDs/revision. Same-count replacements within
 * one anchor are indistinguishable; amounts and ledger times are NOT identity. */
export function quotaWarningCondition(report: ProviderUsage): string | null {
  const balance = report.balance;
  return balance?.source === "bawt_recorded_estimate" && Number.isFinite(balance.as_of) &&
    Number.isSafeInteger(balance.unpriced_turns) && balance.unpriced_turns! > 0
    ? JSON.stringify([balance.as_of, balance.unpriced_turns]) : null;
}

export function restoreQuotaWarningDismissals(value: unknown): QuotaWarningDismissal[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is QuotaWarningDismissal => !!entry && typeof entry === "object" &&
    typeof entry.user === "string" && !!entry.user && typeof entry.provider === "string" &&
    !!entry.provider && typeof entry.condition === "string" && !!entry.condition).slice(-200);
}

interface DismissalStore {
  dismissed: QuotaWarningDismissal[];
  acknowledge: (report: ProviderUsage, user: string) => void;
  observe: (report: ProviderUsage, user: string) => void;
}

const STORAGE_KEY = "quota-warning-dismissals-v1";

/** The dismissals another tab may have written since this one loaded. Every
 * write starts from them, so a tab never puts back its stale list (TASK-3266). */
function latestDismissals(fallback: QuotaWarningDismissal[]): QuotaWarningDismissal[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return fallback;
    const parsed = JSON.parse(raw) as { state?: { dismissed?: unknown } };
    return restoreQuotaWarningDismissals(parsed?.state?.dismissed);
  } catch { return fallback; }
}

/** Browser-local presentation preference only: no accounting/provider writes. */
export const useQuotaWarningDismissals = create<DismissalStore>()(persist((set, get) => ({
  dismissed: [],
  acknowledge: (report, user) => {
    const condition = quotaWarningCondition(report);
    if (!user || !condition) return;
    set((state) => ({ dismissed: [
      ...latestDismissals(state.dismissed).filter((entry) => entry.user !== user || entry.provider !== report.provider),
      { user, provider: report.provider, condition },
    ].slice(-200) }));
  },
  observe: (report, user) => {
    // Missing reports/counts, errors, and cached data cannot prove recovery.
    if (!user || report.status !== "ok" || !report.available || report.cached ||
      report.balance?.source !== "bawt_recorded_estimate" || !Number.isFinite(report.balance.as_of) ||
      !Number.isSafeInteger(report.balance.unpriced_turns) || report.balance.unpriced_turns! < 0) return;
    const condition = quotaWarningCondition(report);
    const stale = (entries: QuotaWarningDismissal[]) => entries.some((entry) => entry.user === user &&
      entry.provider === report.provider && entry.condition !== condition);
    // persist writes storage on every set(), even an unchanged one, so only
    // set when an entry actually ended, and from the latest stored list.
    if (!stale(get().dismissed)) return;
    const latest = latestDismissals(get().dismissed);
    set({ dismissed: latest.filter((entry) => entry.user !== user ||
      entry.provider !== report.provider || entry.condition === condition) });
  },
}), {
  name: STORAGE_KEY,
  // Storage may be unavailable; keep the in-memory acknowledgement usable.
  storage: createJSONStorage(() => ({
    getItem: (name) => { try { return window.localStorage.getItem(name); } catch { return null; } },
    setItem: (name, value) => { try { window.localStorage.setItem(name, value); } catch { /* browser-local only */ } },
    removeItem: (name) => { try { window.localStorage.removeItem(name); } catch { /* browser-local only */ } },
  })),
  partialize: (state) => ({ dismissed: state.dismissed }),
  merge: (persisted, current) => ({ ...current, dismissed: restoreQuotaWarningDismissals(
    persisted && typeof persisted === "object" && "dismissed" in persisted ? persisted.dismissed : undefined,
  ) }),
}));

// Another tab's dismissal shows here too, without a reload.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY) void useQuotaWarningDismissals.persist.rehydrate();
  });
}

/** Server preference (per user, every browser and device): provider -> the
 * condition dismissed. TASK-3266: a browser-local dismissal had to be repeated
 * in each browser. The local store above stays as this browser's instant copy. */
export const QUOTA_DISMISSALS_PREF_KEY = ACCOUNT_PREF_KEYS.quotaDismissals;
type ServerDismissals = Record<string, string>;

export function useQuotaWarningAcknowledgment(report: ProviderUsage) {
  const user = useAppStore((state) => state.selectedUser);
  const prefs = usePreferences();
  const saved = prefs.get<ServerDismissals>(QUOTA_DISMISSALS_PREF_KEY, {});
  const server = useMemo<ServerDismissals>(() =>
    saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {}, [saved]);
  const dismissed = useQuotaWarningDismissals((state) => state.dismissed);
  const acknowledge = useQuotaWarningDismissals((state) => state.acknowledge);
  const observe = useQuotaWarningDismissals((state) => state.observe);
  const condition = quotaWarningCondition(report);
  const serverEntry = server[report.provider];
  useEffect(() => { observe(report, user); }, [report, user, observe]);
  useEffect(() => {
    // The same evidence observe() needs before ending a dismissal.
    if (prefs.loading || serverEntry === undefined || report.status !== "ok" || !report.available ||
      report.cached || report.balance?.source !== "bawt_recorded_estimate" ||
      !Number.isFinite(report.balance.as_of) || !Number.isSafeInteger(report.balance.unpriced_turns)) return;
    if (serverEntry === condition) return;
    const next = { ...server };
    delete next[report.provider];
    prefs.set(QUOTA_DISMISSALS_PREF_KEY, next);
  }, [prefs, server, serverEntry, condition, report]);
  return {
    acknowledged: !!user && !!condition && (serverEntry === condition || dismissed.some((entry) =>
      entry.user === user && entry.provider === report.provider && entry.condition === condition)),
    canAcknowledge: !!user && !!condition,
    acknowledge: () => {
      acknowledge(report, user);
      if (condition) prefs.set(QUOTA_DISMISSALS_PREF_KEY, { ...server, [report.provider]: condition });
    },
  };
}
