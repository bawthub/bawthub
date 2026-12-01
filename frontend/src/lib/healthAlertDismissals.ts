import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { SystemHealthAlert } from "./systemHealthView";

export type HealthDismissal = { user: string; key: string; incident: string };
const incident = (alert: SystemHealthAlert) => JSON.stringify([alert.incidentId, alert.severity]);

export function visibleHealthAlerts(alerts: SystemHealthAlert[], dismissed: HealthDismissal[], user: string) {
  return alerts.filter((alert) => !dismissed.some((entry) =>
    entry.user === user && entry.key === alert.key && entry.incident === incident(alert)));
}

export function dismissHealthAlerts(dismissed: HealthDismissal[], alerts: SystemHealthAlert[], user: string) {
  const keys = new Set(alerts.map((alert) => alert.key));
  return [...dismissed.filter((entry) => entry.user !== user || !keys.has(entry.key)),
    ...alerts.map((alert) => ({ user, key: alert.key, incident: incident(alert) }))].slice(-200);
}

export function restoreHealthDismissals(value: unknown): HealthDismissal[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is HealthDismissal => !!entry && typeof entry === "object"
    && typeof entry.user === "string" && typeof entry.key === "string" && typeof entry.incident === "string").slice(-200);
}

interface DismissalStore {
  dismissed: HealthDismissal[];
  dismiss: (alerts: SystemHealthAlert[], user: string) => void;
  reconcile: (alerts: SystemHealthAlert[], user: string) => void;
}

// Browser-local, user-scoped acknowledgement. Never changes actual health.
export const useHealthAlertDismissals = create<DismissalStore>()(persist((set) => ({
  dismissed: [],
  dismiss: (alerts, user) => set((state) => ({ dismissed: dismissHealthAlerts(state.dismissed, alerts, user) })),
  reconcile: (alerts, user) => set((state) => {
    const keys = new Set(alerts.map((alert) => alert.key));
    const dismissed = state.dismissed.filter((entry) => entry.user !== user || keys.has(entry.key));
    return dismissed.length === state.dismissed.length ? state : { dismissed };
  }),
}), {
  name: "health-alert-dismissals-v1",
  partialize: (state) => ({ dismissed: state.dismissed }),
  merge: (persisted, current) => ({ ...current, dismissed: restoreHealthDismissals(
    persisted && typeof persisted === "object" && "dismissed" in persisted ? persisted.dismissed : undefined,
  ) }),
}));
