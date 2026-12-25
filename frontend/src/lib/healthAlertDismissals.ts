import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEVICE_STORE_KEYS } from "@/lib/prefKeys";
import { MONITOR_INCIDENT_PREFIX, type SystemHealthAlert } from "./systemHealthView";

/** `at`: when it was dismissed (ms); absent on entries saved before TASK-3921. */
export type HealthDismissal = { user: string; key: string; incident: string; at?: number };
const incident = (alert: SystemHealthAlert) => JSON.stringify([alert.incidentId, alert.severity]);
const recordedOutage = (entry: HealthDismissal) => entry.incident.startsWith(`["${MONITOR_INCIDENT_PREFIX}`);

/**
 * TASK-3921: whether a dismissal covers this alert's current outage. Reports of
 * one outage don't all name it: it is recorded only after a few failed checks,
 * and a server that can't read the record sends a derived incident. When only
 * one side is recorded, the dismissal covers the alert only if the check was
 * already failing then and hasn't recovered since; an outage that merely
 * started soon after is a new one, even if this page never saw the recovery
 * between them.
 */
function covers(entry: HealthDismissal, alert: SystemHealthAlert, user: string): boolean {
  if (entry.user !== user || entry.key !== alert.key) return false;
  if (entry.incident === incident(alert)) return true;
  const recorded = !!alert.incidentId?.startsWith(MONITOR_INCIDENT_PREFIX);
  if (entry.at === undefined || recordedOutage(entry) === recorded) return false;
  return entry.incident.endsWith(`,${JSON.stringify(alert.severity)}]`)
    && [alert.since, alert.failingSince].some((start) => Date.parse(start ?? "") <= entry.at!);
}

export function visibleHealthAlerts(alerts: SystemHealthAlert[], dismissed: HealthDismissal[], user: string) {
  return alerts.filter((alert) => !dismissed.some((entry) => covers(entry, alert, user)));
}

/** After a fresh report: name the recorded outage a dismissal turned out to
 * cover, and forget derived ones whose alert is gone. A recorded outage stays
 * dismissed even if one report misses it; the next outage has its own id. */
export function reconcileHealthDismissals(dismissed: HealthDismissal[], alerts: SystemHealthAlert[], user: string): HealthDismissal[] {
  const next = dismissed.flatMap((entry) => {
    if (entry.user !== user || recordedOutage(entry)) return [entry];
    const alert = alerts.find((candidate) => candidate.key === entry.key);
    if (!alert) return [];
    return [covers(entry, alert, user) && entry.incident !== incident(alert) ? { ...entry, incident: incident(alert) } : entry];
  });
  return next.length === dismissed.length && next.every((entry, i) => entry === dismissed[i]) ? dismissed : next;
}

export function dismissHealthAlerts(dismissed: HealthDismissal[], alerts: SystemHealthAlert[], user: string, at = Date.now()) {
  const keys = new Set(alerts.map((alert) => alert.key));
  return [...dismissed.filter((entry) => entry.user !== user || !keys.has(entry.key)),
    ...alerts.map((alert) => ({ user, key: alert.key, incident: incident(alert), at }))].slice(-200);
}

export function restoreHealthDismissals(value: unknown): HealthDismissal[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is HealthDismissal => !!entry && typeof entry === "object"
    && typeof entry.user === "string" && typeof entry.key === "string" && typeof entry.incident === "string"
    && (entry.at === undefined || typeof entry.at === "number")).slice(-200);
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
    const dismissed = reconcileHealthDismissals(state.dismissed, alerts, user);
    return dismissed === state.dismissed ? state : { dismissed };
  }),
}), {
  name: DEVICE_STORE_KEYS.healthDismissals,
  partialize: (state) => ({ dismissed: state.dismissed }),
  merge: (persisted, current) => ({ ...current, dismissed: restoreHealthDismissals(
    persisted && typeof persisted === "object" && "dismissed" in persisted ? persisted.dismissed : undefined,
  ) }),
}));
