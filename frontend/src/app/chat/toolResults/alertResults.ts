/**
 * Monitors, the notification inbox and notify_user (TASK-2620), parsed into
 * view models plus a header summary each. React-free.
 */

import { asRecord, clip, everyRow, finishedResult, humanize, num, plural, str, toolArgs, unwrapToolResult, type Json } from "./parse";

type Call = { name?: string; status?: string; error?: boolean; result?: unknown; arguments?: unknown };

/* ─── monitors_* ─────────────────────────────────────── */

export interface MonitorRow {
  slug: string;
  name?: string;
  group?: string;
  kind?: string;
  target?: string;
  status?: string;
  reason?: string;
  critical?: boolean;
  enabled?: boolean;
  latencyMs?: number;
  since?: string;
  asleep?: boolean;
  mutedUntil?: string;
}

const bool = (value: unknown) => (typeof value === "boolean" ? value : undefined);

function monitorRow(raw: Json): MonitorRow | null {
  const slug = str(raw.slug);
  if (!slug) return null;
  return {
    slug,
    name: str(raw.name),
    group: str(raw.group),
    kind: str(raw.kind),
    target: str(raw.target),
    status: str(raw.status),
    reason: str(raw.reason),
    critical: bool(raw.critical),
    enabled: bool(raw.enabled),
    latencyMs: num(raw.latencyMs),
    since: str(raw.since),
    asleep: bool(raw.asleep),
    mutedUntil: str(asRecord(raw.config)?.mutedUntil),
  };
}

export type MonitorsView =
  | { kind: "list"; rows: MonitorRow[] }
  | { kind: "test"; row: MonitorRow }
  | { kind: "saved"; row: MonitorRow }
  | { kind: "error"; error: string };

export const parseMonitors = (raw: unknown) => unwrapToolResult(raw, (value): MonitorsView | null => {
  const record = asRecord(value);
  if (!record) return null;
  if (Array.isArray(record.monitors)) {
    const rows = everyRow(record.monitors, monitorRow);
    return rows ? { kind: "list", rows } : null;
  }
  const check = asRecord(record.check);
  const saved = check ? monitorRow(check) : null;
  if (saved) return { kind: "saved", row: saved };
  // {error} alone ("no monitor 'x'") or the backend's {error, status}.
  const error = str(record.error);
  if (error && Object.keys(record).every((key) => key === "error" || key === "status")) return { kind: "error", error };
  const tested = "status" in record ? monitorRow(record) : null;
  return tested ? { kind: "test", row: tested } : null;
});

export function monitorTone(row: Pick<MonitorRow, "status" | "enabled">): "good" | "bad" | "wait" {
  if (row.enabled === false) return "wait";
  return /^(ok|up|healthy)$/i.test(row.status ?? "") ? "good" : /down|fail|error|critical|stale/i.test(row.status ?? "") ? "bad" : "wait";
}

export function monitorsSummary(call: Call): string | null {
  const view = finishedResult(call, parseMonitors);
  if (!view) return null;
  if (view.kind === "error") return `Failed: ${clip(view.error, 60)}`;
  if (view.kind === "saved") return /mute/.test(call.name ?? "") ? `${view.row.mutedUntil ? "Muted" : "Unmuted"} ${view.row.slug}` : `Saved ${view.row.slug}`;
  if (view.kind === "test") {
    const status = view.row.status ? (/^ok$/i.test(view.row.status) ? "OK" : humanize(view.row.status)) : null;
    return [view.row.slug, status, view.row.asleep ? "asleep" : null].filter(Boolean).join(" · ");
  }
  if (!view.rows.length) return "No monitors";
  const down = view.rows.filter((row) => monitorTone(row) === "bad").length;
  const ok = view.rows.filter((row) => monitorTone(row) === "good").length;
  return [plural(view.rows.length, "monitor"), down ? `${down} down` : ok === view.rows.length ? "all OK" : null].filter(Boolean).join(" · ");
}

/* ─── notifications_list ─────────────────────────────── */

export interface NotificationRow { at?: string; kind?: string; severity?: string; bot?: string; title: string; body?: string; read?: boolean; link?: string }
export interface NotificationsView { rows: NotificationRow[]; error?: string }

export const parseNotifications = (raw: unknown) => unwrapToolResult(raw, (value): NotificationsView | null => {
  const record = asRecord(value);
  if (!record) return null;
  if (Array.isArray(record.items)) {
    const rows = everyRow(record.items, (item): NotificationRow | null => {
      const title = str(item.title) ?? str(item.body);
      return title ? {
        at: str(item.time), kind: str(item.kind), severity: str(item.severity), bot: str(item.bot), title,
        body: str(item.title) ? str(item.body) : undefined, read: bool(item.read), link: str(item.link),
      } : null;
    });
    return rows ? { rows } : null;
  }
  const error = str(record.error);
  return error && Object.keys(record).length <= 2 ? { rows: [], error } : null;
});

export function notificationsSummary(call: Call): string | null {
  const view = finishedResult(call, parseNotifications);
  if (!view) return null;
  if (view.error) return `Couldn't list: ${clip(view.error, 50)}`;
  if (!view.rows.length) return "No notifications";
  const unread = view.rows.filter((row) => row.read === false).length;
  return [plural(view.rows.length, "notification"), unread ? `${unread} unread` : null].filter(Boolean).join(" · ");
}

/* ─── notify_user ────────────────────────────────────── */

export interface NotifyView {
  outcome: string;
  sent: boolean;
  /** It was a call, and a phone rang. */
  rang: boolean;
  refusal?: string;
  detail?: string;
  services: [string, string][];
  title?: string;
  message?: string;
  urgency?: string;
}

export function parseNotify(raw: unknown, args?: unknown): NotifyView | null {
  const request = toolArgs(args);
  return unwrapToolResult(raw, (value) => {
    const record = asRecord(value);
    const outcome = str(record?.result);
    if (!record || !outcome || !(str(record.id) || asRecord(record.services))) return null;
    return {
      outcome,
      sent: outcome === "sent",
      rang: record.rang === true,
      refusal: outcome.startsWith("refused:") ? outcome.slice("refused:".length) : undefined,
      detail: str(record.detail),
      services: Object.entries(asRecord(record.services) ?? {}).flatMap(([name, state]): [string, string][] => (typeof state === "string" ? [[name, state]] : [])),
      title: str(request.title),
      message: str(request.message),
      urgency: str(request.urgency),
    };
  });
}

/** "suppressed:rate_limit" → "Suppressed: rate limit". */
export function notifyOutcomeLabel(outcome: string): string {
  const [head, ...rest] = outcome.split(":");
  const tail = rest.join(":");
  return tail ? `${humanize(head)}: ${humanize(tail).toLowerCase()}` : humanize(head);
}

export function notifySummary(call: Call): string | null {
  const view = finishedResult(call, (raw) => parseNotify(raw, call.arguments));
  if (!view) return null;
  return [view.rang ? "Phone rang" : view.sent ? "Sent" : notifyOutcomeLabel(view.outcome), view.title ? clip(view.title, 60) : null].filter(Boolean).join(" · ");
}
