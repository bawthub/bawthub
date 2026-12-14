import { APP_RESYNC_EVENT } from "../chat/stream/appResync";
import type { UnreadByBot } from "@/lib/notificationSeverity";

type Listen = Pick<EventTarget, "addEventListener" | "removeEventListener">;

/** `notification_changed` frames (TASK-3183), relayed by windowRelays. */
export const NOTIFICATION_CHANGED_WINDOW_EVENT = "app:notification-changed";

export interface FeedRefreshTriggerDeps {
  win?: Listen;
}

/** One bell entry, as GET /api/notifications and the live event carry it. */
export interface FeedRow {
  id: string;
  botId: string;
  turnId: string;
  title: string;
  body: string | null;
  createdAt: string;
  readAt: string | null;
  [key: string]: unknown;
}

export interface FeedSnapshot<Row extends FeedRow = FeedRow> {
  items: Row[];
  unreadByBot: UnreadByBot;
  /** Server clock of the read (ms); events older than it are already in it. */
  asOf?: number;
}

export interface NotificationReadScope {
  read_at: string;
  all?: boolean;
  ids?: string[];
  bot_id?: string | null;
  approval_request_ids?: string[];
}

export interface NotificationChangedEvent {
  _type: "notification_changed";
  user_id: string;
  at: number;
  items: FeedRow[];
  read: NotificationReadScope | null;
  unread_by_bot: UnreadByBot;
  /** A changed row was too long to carry: reload the feed. */
  reload?: boolean;
}

export function parseNotificationChanged(detail: unknown): NotificationChangedEvent | null {
  const raw = detail as Partial<NotificationChangedEvent> | null;
  if (!raw || raw._type !== "notification_changed" || typeof raw.user_id !== "string") return null;
  if (typeof raw.at !== "number" || !Array.isArray(raw.items) || !raw.unread_by_bot || typeof raw.unread_by_bot !== "object") return null;
  const items = raw.items.filter((row): row is FeedRow =>
    !!row && typeof row.id === "string" && typeof row.botId === "string" && typeof row.createdAt === "string");
  return {
    _type: "notification_changed", user_id: raw.user_id, at: raw.at, items, read: raw.read ?? null,
    unread_by_bot: raw.unread_by_bot, reload: raw.reload === true,
  };
}

function readScopeMatches(row: FeedRow, read: NotificationReadScope): boolean {
  if (row.readAt) return false;
  if (read.ids?.length && !read.ids.includes(row.id)) return false;
  if (read.bot_id && row.botId !== read.bot_id) return false;
  if (read.approval_request_ids?.length) {
    const metadata = row.metadata as { type?: unknown; requestId?: unknown } | null | undefined;
    if (metadata?.type !== "approval" || typeof metadata.requestId !== "string") return false;
    if (!read.approval_request_ids.includes(metadata.requestId)) return false;
  }
  return true;
}

/**
 * Write one `notification_changed` event onto a feed (TASK-3183): upsert its
 * rows (newest first, the read's page size), stamp a mark-read and take the
 * server's unread aggregate. Ordering is the ledger's job (createFeedLedger).
 */
export function applyNotificationChange<Row extends FeedRow>(
  feed: FeedSnapshot<Row>,
  event: NotificationChangedEvent,
  limit: number,
): FeedSnapshot<Row> {
  const byId = new Map(feed.items.map((row) => [row.id, row]));
  for (const row of event.items) byId.set(row.id, { ...byId.get(row.id), ...row } as Row);
  let items = [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  // An updated row older than the page stays out, as the read would leave it.
  items = items.slice(0, Math.max(limit, feed.items.length));
  if (event.read) {
    const read = event.read;
    items = items.map((row) => readScopeMatches(row, read) ? { ...row, readAt: read.read_at } : row);
  }
  return { ...feed, items, unreadByBot: event.unread_by_bot };
}

/** Events kept past the last read; beyond this the feed reloads instead. */
export const FEED_LEDGER_MAX_EVENTS = 500;

export interface FeedLedger<Row extends FeedRow> {
  /** A completed read: the feed to cache (read + every newer event, in server order). */
  read(snapshot: FeedSnapshot<Row>): FeedSnapshot<Row>;
  /** A live event: the feed to cache, or undefined while no read has landed. */
  event(event: NotificationChangedEvent): FeedSnapshot<Row> | undefined;
  /** True when the ledger can't reproduce the feed (overflow or reload event). */
  needsReload(): boolean;
}

/**
 * The bell's feed as a read plus the events after it (TASK-3183, codex r1
 * blockers 2 and 3). The cache is always re-folded from that base in server
 * `at` order, so:
 * - an event that lands while a read is in flight is reapplied on the read's
 *   result instead of being overwritten by the older snapshot;
 * - events that arrive out of order (two writers) are folded in their server
 *   order, so an older event's distinct row is never dropped.
 * Events older than the read's `asOf` were committed before it and are in it.
 */
export function createFeedLedger<Row extends FeedRow>(limit: number): FeedLedger<Row> {
  let base: FeedSnapshot<Row> | undefined;
  let events: NotificationChangedEvent[] = [];
  // Server time of the newest reload frame (or overflow) not yet covered by a
  // read. Only a read that started after it clears it (codex r2 blocker 2): a
  // read already in flight when the frame arrived predates the row.
  let reloadAt = -Infinity;
  const fold = (): FeedSnapshot<Row> | undefined => {
    if (!base) return undefined;
    let feed = base;
    for (const event of events) feed = applyNotificationChange(feed, event, limit);
    const last = events[events.length - 1];
    return last ? { ...feed, asOf: Math.max(base.asOf ?? 0, last.at) } : feed;
  };
  return {
    read(snapshot) {
      base = snapshot;
      const asOf = typeof snapshot.asOf === "number" ? snapshot.asOf : -Infinity;
      events = events.filter((event) => event.at >= asOf && !event.reload);
      if (asOf > reloadAt) reloadAt = -Infinity;
      return fold()!;
    },
    event(event) {
      if (base && typeof base.asOf === "number" && event.at < base.asOf) return fold();
      if (event.reload) reloadAt = Math.max(reloadAt, event.at);
      let index = events.length;
      while (index > 0 && events[index - 1].at > event.at) index--;
      events.splice(index, 0, event);
      if (events.length > FEED_LEDGER_MAX_EVENTS) {
        events = events.slice(-FEED_LEDGER_MAX_EVENTS);
        reloadAt = Math.max(reloadAt, events[events.length - 1].at);
      }
      return fold();
    },
    needsReload: () => reloadAt !== -Infinity,
  };
}

/**
 * How the bell's feed stays current (TASK-1672, TASK-3183). Live: each
 * `notification_changed` frame carries the changed rows, which `patch` writes
 * into the cache; no event causes a reload. Recovery: `app:resync` (connect,
 * reconnect, wake, bfcache restore, network return) reloads it via `refresh`.
 */
export function installFeedRefreshTriggers(
  refresh: () => void,
  patch: (event: NotificationChangedEvent) => void,
  deps: FeedRefreshTriggerDeps = {},
): () => void {
  const win = deps.win ?? window;
  const onChange = (event: Event) => {
    const parsed = parseNotificationChanged((event as CustomEvent).detail);
    if (parsed) patch(parsed);
  };
  win.addEventListener(APP_RESYNC_EVENT, refresh);
  win.addEventListener(NOTIFICATION_CHANGED_WINDOW_EVENT, onChange);
  return () => {
    win.removeEventListener(APP_RESYNC_EVENT, refresh);
    win.removeEventListener(NOTIFICATION_CHANGED_WINDOW_EVENT, onChange);
  };
}
