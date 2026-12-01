import { useEffect } from "react";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { useAppStore } from "@/app/useAppStore";
import type { ProviderUsage } from "../useUsage";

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

/** Browser-local presentation preference only: no accounting/provider writes. */
export const useQuotaWarningDismissals = create<DismissalStore>()(persist((set) => ({
  dismissed: [],
  acknowledge: (report, user) => {
    const condition = quotaWarningCondition(report);
    if (!user || !condition) return;
    set((state) => ({ dismissed: [
      ...state.dismissed.filter((entry) => entry.user !== user || entry.provider !== report.provider),
      { user, provider: report.provider, condition },
    ].slice(-200) }));
  },
  observe: (report, user) => {
    // Missing reports/counts, errors, and cached data cannot prove recovery.
    if (!user || report.status !== "ok" || !report.available || report.cached ||
      report.balance?.source !== "bawt_recorded_estimate" || !Number.isFinite(report.balance.as_of) ||
      !Number.isSafeInteger(report.balance.unpriced_turns) || report.balance.unpriced_turns! < 0) return;
    const condition = quotaWarningCondition(report);
    set((state) => {
      const dismissed = state.dismissed.filter((entry) => entry.user !== user ||
        entry.provider !== report.provider || entry.condition === condition);
      return dismissed.length === state.dismissed.length ? state : { dismissed };
    });
  },
}), {
  name: "quota-warning-dismissals-v1",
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

export function useQuotaWarningAcknowledgment(report: ProviderUsage) {
  const user = useAppStore((state) => state.selectedUser);
  const dismissed = useQuotaWarningDismissals((state) => state.dismissed);
  const acknowledge = useQuotaWarningDismissals((state) => state.acknowledge);
  const observe = useQuotaWarningDismissals((state) => state.observe);
  const condition = quotaWarningCondition(report);
  useEffect(() => { observe(report, user); }, [report, user, observe]);
  return {
    acknowledged: !!user && !!condition && dismissed.some((entry) => entry.user === user &&
      entry.provider === report.provider && entry.condition === condition),
    canAcknowledge: !!user && !!condition,
    acknowledge: () => acknowledge(report, user),
  };
}
