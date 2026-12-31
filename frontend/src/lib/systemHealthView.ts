import type { HealthStatus, ProviderCheckDetail, SystemHealthPayload } from "./systemHealth";
import type { NotificationSeverity } from "./notificationSeverity";

export type HealthDisplayStatus = HealthStatus | "unknown" | "loading";
export const HEALTH_STATUS_LABEL: Record<HealthDisplayStatus, string> = {
  ok: "All systems OK", degraded: "System health degraded", down: "Critical systems down",
  unknown: "System health unavailable", loading: "Checking system health",
};

/** Never turn a failed refresh (even with cached green data) into an all-clear.
 * `maxAgeMs` null: the verdict is pushed (TASK-2105 S4), so an unchanged one
 * is current however old its checkedAt; a number bounds a polled verdict. */
export function systemHealthView(data: SystemHealthPayload | undefined, failed: boolean, now = Date.now(), maxAgeMs: number | null = 60_000) {
  const checkedAt = data ? Date.parse(data.checkedAt) : NaN;
  const stale = !!data && (!Number.isFinite(checkedAt) || (maxAgeMs !== null && now - checkedAt > maxAgeMs));
  const status: HealthDisplayStatus = failed || stale ? "unknown" : data?.status ?? "loading";
  const problems = data?.checks.filter((check) => check.status !== "ok") ?? [];
  return { status, label: HEALTH_STATUS_LABEL[status], problems };
}

/** Marks an incident id that names a recorded outage, not a derived one. */
export const MONITOR_INCIDENT_PREFIX = "monitor:";

export type SystemHealthAlert = {
  key: string;
  label: string;
  reason: string;
  severity: NotificationSeverity;
  /** From a critical check (or health itself unconfirmable) — Home → Needs you shows only these. */
  critical: boolean;
  /** Stable across polls; changes when a check enters a new incident. */
  incidentId?: string;
  /** When the current status began, as the server reports it. */
  since?: string | null;
  /** When the server first saw this unbroken run of failures; before `since` for a recorded outage. */
  failingSince?: string;
  /** When the trouble started, for display; absent when the server only knows it was already failing. */
  startedAt?: string;
  /** The check's kind; absent for the synthetic "health unavailable" alert. */
  kind?: string;
  /** Provider checks: the credential's purpose and how to replace it (TASK-2728). */
  provider?: ProviderCheckDetail;
};

/**
 * Live health alerts — the single derivation behind the notification bell (every
 * failing check, the global signal) and Home → Needs you (the `critical` subset).
 * Only a critical check that is down is CRITICAL; any other failure, and
 * unconfirmable health, is WARNING. Alerts clear themselves on recovery. A muted
 * check raises nothing until its mute ends.
 */
export function systemHealthAlerts(view: ReturnType<typeof systemHealthView>): SystemHealthAlert[] {
  const alerts: SystemHealthAlert[] = view.problems.filter((check) => !check.muted).map((check) => ({
    key: check.slug,
    // TASK-1712: a recorded monitor episode is the incident; otherwise derive one.
    incidentId: check.episode ? `${MONITOR_INCIDENT_PREFIX}${check.slug}:${check.episode}` : JSON.stringify([check.since, check.status, check.children
      ?.filter((child) => child.status !== "ok")
      .map((child) => `${child.name}:${child.status}${child.episode ? `:${child.episode}` : ""}`).sort()]),
    since: check.since,
    failingSince: check.failingSince,
    ...(check.since && !check.sinceAtLeast
      // After a restart the first failure this server saw is later than the recorded start.
      ? { startedAt: check.failingSince && Date.parse(check.failingSince) < Date.parse(check.since) ? check.failingSince : check.since } : {}),
    label: `${check.name}: ${check.status}`,
    reason: check.reason || check.children?.filter((child) => child.status !== "ok")
      .map((child) => `${child.name}: ${child.reason || child.status}`).join("; ") || "Open System settings for details.",
    severity: check.critical && check.status === "down" ? "CRITICAL" : "WARNING",
    critical: check.critical,
    kind: check.kind,
    ...(check.provider ? { provider: check.provider } : {}),
  }));
  if (view.status === "unknown") alerts.unshift({ key: "health-unavailable", label: view.label,
    reason: "Cannot confirm current health. Any retained failures below are from the last report.",
    severity: "WARNING", critical: true });
  return alerts;
}
