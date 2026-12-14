/**
 * TASK-3183: the bell's rows, as the read returns them and as live events carry them.
 *
 * Every write to a user's bell entries publishes `notification_changed` with
 * the changed rows, the read scope of a mark-read and the full unread
 * aggregate. Open windows patch their bell from it; they reload only on page
 * load and app:resync. `at` and the read's `asOf` share this server's clock,
 * so a window keeps whichever is newer (a replayed event can arrive after a
 * resync reload).
 */
import type { BotReplyNotification } from "@prisma/client";
import { prisma } from "./prisma";
import { publishNotificationChanged } from "./taskWrites/publish";
import { emptyUnreadBySeverity, type UnreadByBot } from "@/lib/notificationSeverity";
import { ANONYMOUS_ENTITY } from "./identity/subject";
import { rowFitsEvent } from "./notificationEventRows";

export interface NotificationItem {
  id: string;
  botId: string;
  turnId: string;
  title: string;
  body: string | null;
  severity: BotReplyNotification["severity"];
  kind: string;
  createdAt: string;
  readAt: string | null;
  metadata: Record<string, unknown> | null;
}

/** The read scope of a committed mark-read (exactly the route's filter). */
export interface NotificationReadScope {
  read_at: string;
  all?: boolean;
  ids?: string[];
  bot_id?: string | null;
  approval_request_ids?: string[];
}

export function notificationItem(row: BotReplyNotification): NotificationItem {
  return {
    id: row.id, botId: row.botId, turnId: row.turnId, title: row.title,
    body: row.body, severity: row.severity, kind: row.kind, createdAt: row.createdAt.toISOString(),
    readAt: row.readAt ? row.readAt.toISOString() : null,
    metadata: row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>) : null,
  };
}

/** The full (unpaginated) unread aggregate; clients derive every count from it. */
export async function readUnreadByBot(entityId: string): Promise<UnreadByBot> {
  const groups = await prisma.botReplyNotification.groupBy({
    by: ["botId", "severity"], where: { entityId, readAt: null }, _count: { _all: true },
  });
  const unreadByBot: UnreadByBot = {};
  for (const group of groups) {
    (unreadByBot[group.botId] ??= emptyUnreadBySeverity())[group.severity] = group._count._all;
  }
  return unreadByBot;
}

/** llm-bawt's per-event row cap (routes/task_events.py MAX_NOTIFICATION_ITEMS). */
const MAX_EVENT_ITEMS = 100;


/**
 * Publish what a committed write changed for `entityId`: the rows keyed by
 * `turnIds` (re-read, so the event carries exactly what a reload would) and/or
 * a mark-read scope. Best effort and never rejects: the write has committed,
 * and a window that misses the event reloads on its next resync.
 */
export async function publishNotificationRows(
  entityId: string,
  change: { turnIds?: readonly string[]; read?: NotificationReadScope; reload?: boolean },
): Promise<void> {
  // Nobody can subscribe as `_anonymous`: unbound windows never read row
  // events (upstreamUserBinding), and its bell read needs a bound user.
  if (entityId === ANONYMOUS_ENTITY) return;
  try {
    const at = Date.now();
    const turnIds = [...new Set(change.turnIds ?? [])].slice(0, MAX_EVENT_ITEMS);
    const [rows, unreadByBot] = await Promise.all([
      turnIds.length
        ? prisma.botReplyNotification.findMany({ where: { entityId, turnId: { in: turnIds } } })
        : Promise.resolve([] as BotReplyNotification[]),
      readUnreadByBot(entityId),
    ]);
    const items = rows.map(notificationItem);
    const carried = items.filter(rowFitsEvent);
    await publishNotificationChanged({
      _type: "notification_changed",
      user_id: entityId,
      at,
      items: carried,
      reload: change.reload === true || carried.length < items.length,
      read: change.read ?? null,
      unread_by_bot: unreadByBot,
    });
  } catch (err) {
    console.warn("[notifications] change publish failed; windows reload on resync", err instanceof Error ? err.name : "unknown");
  }
}
