/** TASK-3183: which bell rows a notification_changed event may carry (prisma-free, for tests). */

interface CarriedRow {
  id: string;
  botId: string;
  turnId: string;
  title: string;
  body: string | null;
  kind: string;
}

/**
 * Whether llm-bawt's NotificationRow accepts this row (task_events.py caps).
 * POST /api/notifications stores longer text than the event may carry; such a
 * row goes out as `reload: true` so windows re-read it instead of losing it.
 */
export function rowFitsEvent(row: CarriedRow): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(row.id)
    && row.botId.length >= 1 && row.botId.length <= 128
    && row.turnId.length >= 1 && row.turnId.length <= 512
    && row.title.length <= 2000
    && (row.body === null || row.body.length <= 20000)
    && row.kind.length >= 1 && row.kind.length <= 64;
}
