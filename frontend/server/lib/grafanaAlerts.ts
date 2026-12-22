/**
 * Grafana alert webhooks into the bell (TASK-2066). Pure; no database.
 *
 * Grafana's standard webhook payload carries one or more alerts. Each becomes
 * one bell entry keyed on fingerprint + startsAt, so a 4h repeat of the same
 * firing alert and its resolve all map to the same entry (TASK-3774).
 */
import type { NotificationSeverity } from "@/lib/notificationSeverity";

export const ALERT_BOT_ID = "grafana";
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export type AlertEntry = {
  turnId: string;
  title: string;
  body: string | null;
  severity: NotificationSeverity;
  metadata: {
    type: "alert"; status: "firing" | "resolved"; alertname: string; fingerprint: string;
    startsAt: string; endsAt: string | null; link: string | null;
  };
};

function str(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  return t ? [...t].slice(0, max).join("") : null;
}

function httpUrl(value: unknown): string | null {
  const s = str(value, 2000);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** One alert of the payload, or null when it lacks the fields that key it. */
export function parseAlert(raw: unknown): AlertEntry | null {
  const a = record(raw);
  const labels = record(a.labels);
  const annotations = record(a.annotations);
  const status = a.status === "firing" || a.status === "resolved" ? a.status : null;
  const fingerprint = str(a.fingerprint, 128);
  const startsAt = str(a.startsAt, 64);
  if (!status || !fingerprint || !ID.test(fingerprint) || !startsAt || Number.isNaN(Date.parse(startsAt))) return null;
  const alertname = str(labels.alertname, 120) ?? "Grafana alert";
  const endsAt = str(a.endsAt, 64);
  const critical = str(labels.severity, 32)?.toLowerCase() === "critical";
  return {
    // One key for the alert's whole life; "firing" here is not its status.
    turnId: `alert-firing-${fingerprint}-${new Date(startsAt).toISOString()}`,
    title: `${alertname} ${status}`,
    body: str(annotations.summary, 1000) ?? str(annotations.description, 1000),
    severity: status === "resolved" ? "INFO" : critical ? "CRITICAL" : "WARNING",
    metadata: {
      type: "alert", status, alertname, fingerprint, startsAt,
      endsAt: status === "resolved" && endsAt && !endsAt.startsWith("0001-") ? endsAt : null,
      link: httpUrl(a.dashboardURL) ?? httpUrl(a.panelURL) ?? httpUrl(a.generatorURL),
    },
  };
}

/** Every keyable alert in a Grafana webhook payload (at most 50). */
export function parseGrafanaPayload(raw: unknown): AlertEntry[] {
  const alerts = record(raw).alerts;
  if (!Array.isArray(alerts)) return [];
  return alerts.slice(0, 50).map(parseAlert).filter((e): e is AlertEntry => e !== null);
}
