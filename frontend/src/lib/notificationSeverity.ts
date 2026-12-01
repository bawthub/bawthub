/**
 * Notification severity — the single vocabulary shared by the Hono
 * notification API (validation + serialization), the persisted
 * `BotReplyNotification.severity` column, and the bell's badge. Live
 * conditions (e.g. system health alerts) use the same scale, so the bell
 * ranks stored notifications and live alerts together. Client-safe.
 */

export const NOTIFICATION_SEVERITIES = ["INFO", "WARNING", "CRITICAL"] as const;
export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

const RANK: Record<NotificationSeverity, number> = { INFO: 0, WARNING: 1, CRITICAL: 2 };

export function isNotificationSeverity(value: unknown): value is NotificationSeverity {
  return typeof value === "string" && (NOTIFICATION_SEVERITIES as readonly string[]).includes(value);
}

/** Highest severity present, or null when there is nothing to rank. */
export function worstSeverity(severities: Iterable<NotificationSeverity>): NotificationSeverity | null {
  let worst: NotificationSeverity | null = null;
  for (const s of severities) if (worst === null || RANK[s] > RANK[worst]) worst = s;
  return worst;
}

/** Unread counts per severity. */
export type UnreadBySeverity = Record<NotificationSeverity, number>;

/**
 * Full unread aggregate per bot, as served by GET /api/notifications. The one
 * source for every unread count: totals and per-bot suppression both derive
 * from it, never from the paginated item list.
 */
export type UnreadByBot = Record<string, UnreadBySeverity>;

export function emptyUnreadBySeverity(): UnreadBySeverity {
  return { INFO: 0, WARNING: 0, CRITICAL: 0 };
}

export function unreadTotal(unread: UnreadBySeverity): number {
  return unread.INFO + unread.WARNING + unread.CRITICAL;
}

/** Sum the per-bot aggregate, optionally leaving one bot out (e.g. the open chat). */
export function unreadSeverityTotals(byBot: UnreadByBot, excludeBotId?: string | null): UnreadBySeverity {
  const totals = emptyUnreadBySeverity();
  for (const [botId, unread] of Object.entries(byBot)) {
    if (botId === excludeBotId) continue;
    for (const s of NOTIFICATION_SEVERITIES) totals[s] += unread[s];
  }
  return totals;
}

/** Bell badge: total count plus the tone of the worst contributing severity. */
export function notificationBadge(input: {
  unread: UnreadBySeverity;
  alerts: readonly { severity: NotificationSeverity }[];
}): { count: number; severity: NotificationSeverity | null } {
  const contributing: NotificationSeverity[] = input.alerts.map((a) => a.severity);
  let count = input.alerts.length;
  for (const s of NOTIFICATION_SEVERITIES) {
    const n = input.unread[s];
    count += n;
    if (n > 0) contributing.push(s);
  }
  return { count, severity: worstSeverity(contributing) };
}

export const NOTIFICATION_BADGE_CLASS: Record<NotificationSeverity, string> = {
  INFO: "bg-cyan-400 text-slate-950",
  WARNING: "bg-amber-400 text-slate-950",
  CRITICAL: "bg-red-500 text-white",
};
