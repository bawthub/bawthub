import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  applyNotificationChange, createFeedLedger, FEED_LEDGER_MAX_EVENTS, installFeedRefreshTriggers, NOTIFICATION_CHANGED_WINDOW_EVENT,
  type FeedRow, type FeedSnapshot, type NotificationChangedEvent,
} from "./feedRefreshTriggers";

const row = (id: string, createdAt: string, extra: Partial<FeedRow> = {}): FeedRow => ({
  id, botId: "bot-a", turnId: `t-${id}`, title: id, body: null, createdAt, readAt: null, ...extra,
});
const counts = (n: number) => ({ "bot-a": { INFO: n, WARNING: 0, CRITICAL: 0 } });
const change = (over: Partial<NotificationChangedEvent> = {}): NotificationChangedEvent => ({
  _type: "notification_changed", user_id: "user-a", at: 2_000, items: [], read: null, unread_by_bot: counts(0), ...over,
});

test("TASK-3183: only app:resync reloads the feed; no event (turn_complete, refresh pokes, topics) does", () => {
  const win = new EventTarget();
  let reloads = 0;
  const off = installFeedRefreshTriggers(() => { reloads += 1; }, () => {}, { win });
  for (const name of ["app:turn-complete", "notifications:refresh", "app:sse-connected", "pageshow", "online", "focus", "visibilitychange"]) {
    win.dispatchEvent(new Event(name));
  }
  win.dispatchEvent(new CustomEvent("app:state-changed", { detail: { topics: ["notifications"] } }));
  assert.equal(reloads, 0);
  win.dispatchEvent(new CustomEvent("app:resync", { detail: { reason: "wake", gapMs: 0 } }));
  assert.equal(reloads, 1);
  off();
  win.dispatchEvent(new CustomEvent("app:resync", { detail: { reason: "wake", gapMs: 0 } }));
  assert.equal(reloads, 1, "uninstall removes the listener");
});

test("TASK-3183: a notification_changed frame is handed to the patcher, malformed ones are not", () => {
  const win = new EventTarget();
  const seen: NotificationChangedEvent[] = [];
  const off = installFeedRefreshTriggers(() => {}, (event) => seen.push(event), { win });
  win.dispatchEvent(new CustomEvent(NOTIFICATION_CHANGED_WINDOW_EVENT, { detail: change({ items: [row("a", "2026-01-01T00:00:00Z")] }) }));
  win.dispatchEvent(new CustomEvent(NOTIFICATION_CHANGED_WINDOW_EVENT, { detail: { _type: "notification_changed" } }));
  off();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].items[0].id, "a");
});

test("TASK-3183: new rows go on top, updated rows merge in place, the page size holds", () => {
  const feed: FeedSnapshot = { items: [row("b", "2026-01-02T00:00:00Z"), row("a", "2026-01-01T00:00:00Z")], unreadByBot: counts(2), asOf: 1_000 };
  const next = applyNotificationChange(feed, change({
    items: [row("c", "2026-01-03T00:00:00Z"), row("a", "2026-01-01T00:00:00Z", { title: "edited" })],
    unread_by_bot: counts(3),
  }), 2)!;
  assert.deepEqual(next.items.map((r) => r.id), ["c", "b"]);
  assert.deepEqual(next.unreadByBot, counts(3));
  const roomy = applyNotificationChange(feed, change({ items: [row("a", "2026-01-01T00:00:00Z", { title: "edited" })] }), 25)!;
  assert.equal(roomy.items.find((r) => r.id === "a")!.title, "edited");
});

test("TASK-3183: a mark-read stamps exactly its scope", () => {
  const feed: FeedSnapshot = {
    items: [
      row("a", "2026-01-03T00:00:00Z"),
      row("b", "2026-01-02T00:00:00Z", { botId: "bot-b" }),
      row("c", "2026-01-01T00:00:00Z", { metadata: { type: "approval", requestId: "req-1" } }),
    ],
    unreadByBot: counts(3),
  };
  const byBot = applyNotificationChange(feed, change({ read: { read_at: "R", bot_id: "bot-b" } }), 25)!;
  assert.deepEqual(byBot.items.map((r) => r.readAt), [null, "R", null]);
  const byApproval = applyNotificationChange(feed, change({ read: { read_at: "R", approval_request_ids: ["req-1"] } }), 25)!;
  assert.deepEqual(byApproval.items.map((r) => r.readAt), [null, null, "R"]);
  const byIds = applyNotificationChange(feed, change({ read: { read_at: "R", ids: ["a"] } }), 25)!;
  assert.deepEqual(byIds.items.map((r) => r.readAt), ["R", null, null]);
  const all = applyNotificationChange(feed, change({ read: { read_at: "R", all: true } }), 25)!;
  assert.deepEqual(all.items.map((r) => r.readAt), ["R", "R", "R"]);
});

test("TASK-3183: a replay older than the read changes nothing; events before any read wait for it", () => {
  const ledger = createFeedLedger(25);
  assert.equal(ledger.event(change({ at: 6_000, items: [row("b", "2026-01-02T00:00:00Z")], unread_by_bot: counts(2) })), undefined);
  const feed = ledger.read({ items: [row("a", "2026-01-01T00:00:00Z")], unreadByBot: counts(1), asOf: 5_000 });
  assert.deepEqual(feed.items.map((r) => r.id), ["b", "a"], "an event newer than the read is applied on it");
  const replay = ledger.event(change({ at: 4_000, items: [row("z", "2026-01-09T00:00:00Z")], unread_by_bot: counts(9) }))!;
  assert.deepEqual(replay.items.map((r) => r.id), ["b", "a"]);
  assert.deepEqual(replay.unreadByBot, counts(2));
});

test("codex r1 blocker 2: an event landing while a read is in flight survives the read", () => {
  const ledger = createFeedLedger(25);
  ledger.read({ items: [], unreadByBot: counts(0), asOf: 1_000 });
  // resync read starts at asOf 2_000 (empty), an event at 2_500 lands, then the read returns.
  ledger.event(change({ at: 2_500, items: [row("new", "2026-01-05T00:00:00Z")], unread_by_bot: counts(1) }));
  const after = ledger.read({ items: [], unreadByBot: counts(0), asOf: 2_000 });
  assert.deepEqual(after.items.map((r) => r.id), ["new"]);
  assert.deepEqual(after.unreadByBot, counts(1));
});

test("codex r1 blocker 3: out-of-order deltas from two writers keep both rows", () => {
  const ledger = createFeedLedger(25);
  ledger.read({ items: [], unreadByBot: counts(0), asOf: 1_000 });
  // Writer B (later at, counts both) arrives before writer A.
  ledger.event(change({ at: 3_000, items: [row("y", "2026-01-02T00:00:00Z")], unread_by_bot: counts(2) }));
  const feed = ledger.event(change({ at: 2_000, items: [row("x", "2026-01-01T00:00:00Z")], unread_by_bot: counts(1) }))!;
  assert.deepEqual(feed.items.map((r) => r.id), ["y", "x"]);
  assert.deepEqual(feed.unreadByBot, counts(2), "the aggregate is the newest event's");
  assert.equal(feed.asOf, 3_000);
});

test("codex r1 blocker 3: an out-of-order mark-read still stamps a row written before it", () => {
  const ledger = createFeedLedger(25);
  ledger.read({ items: [], unreadByBot: counts(0), asOf: 1_000 });
  ledger.event(change({ at: 3_000, read: { read_at: "R", all: true } }));
  const feed = ledger.event(change({ at: 2_000, items: [row("x", "2026-01-01T00:00:00Z")], unread_by_bot: counts(1) }))!;
  assert.equal(feed.items[0].readAt, "R");
  assert.deepEqual(feed.unreadByBot, counts(0));
});

test("codex r1 blocker 5: a reload event or an overflowing ledger asks for a reload until the next read", () => {
  const ledger = createFeedLedger(25);
  ledger.read({ items: [], unreadByBot: counts(0), asOf: 1_000 });
  ledger.event(change({ at: 2_000, reload: true }));
  assert.equal(ledger.needsReload(), true);
  ledger.read({ items: [], unreadByBot: counts(0), asOf: 2_500 });
  assert.equal(ledger.needsReload(), false);
  for (let i = 0; i <= FEED_LEDGER_MAX_EVENTS; i++) ledger.event(change({ at: 3_000 + i }));
  assert.equal(ledger.needsReload(), true);
});

test("codex r2 blocker 2: a read already in flight when a reload frame arrived does not clear it", () => {
  const ledger = createFeedLedger(25);
  // First read starts at asOf 1_000; the reload frame (at 1_500) lands before it returns.
  ledger.event(change({ at: 1_500, reload: true }));
  ledger.read({ items: [], unreadByBot: counts(0), asOf: 1_000 });
  assert.equal(ledger.needsReload(), true, "the old snapshot predates the oversized row");
  ledger.read({ items: [row("big", "2026-01-05T00:00:00Z")], unreadByBot: counts(1), asOf: 2_000 });
  assert.equal(ledger.needsReload(), false);
});

test("codex r2 blocker 2: the bell's read re-reads while a newer reload is pending", () => {
  const src = readFileSync(new URL("./notificationFeed.ts", import.meta.url), "utf8");
  assert.match(src, /if \(!ledger\.needsReload\(\) \|\| attempt >= 2\) return feed;/);
});

test("codex r2 blocker 3: a mark-read names the rows it stamped, so a row created later stays unread", () => {
  const ledger = createFeedLedger(25);
  ledger.read({ items: [row("old", "2026-01-01T00:00:00Z")], unreadByBot: counts(1), asOf: 1_000 });
  // The new row publishes first with a later at; the mark-read's ids are its DB write set.
  ledger.event(change({ at: 2_000, read: { read_at: "R", ids: ["old"] }, unread_by_bot: counts(1) }));
  const feed = ledger.event(change({ at: 1_500, items: [row("new", "2026-01-02T00:00:00Z")], unread_by_bot: counts(2) }))!;
  assert.deepEqual(feed.items.map((r) => [r.id, r.readAt]), [["new", null], ["old", "R"]]);
  const server = readFileSync(new URL("../../../server/routes/remaining.ts", import.meta.url), "utf8");
  assert.match(server, /read: \{ read_at: readAt\.toISOString\(\), ids: stampedIds\.slice\(i, i \+ 100\) \}/);
  assert.doesNotMatch(server, /all: markAll,/);
  // codex r3: one filtered UPDATE ... RETURNING, never select-then-update-by-id.
  assert.match(server, /botReplyNotification\.updateManyAndReturn\(\{\s*where: \{\s*entityId, readAt: null,/);
  assert.doesNotMatch(server, /botReplyNotification\.updateMany\(\{ where: \{ entityId, readAt: null, id: \{ in:/);
});

test("TASK-3183: the bell neither polls nor reloads per event or on open", () => {
  const bell = readFileSync(new URL("../NotificationCenterControl.tsx", import.meta.url), "utf8");
  const feed = readFileSync(new URL("./notificationFeed.ts", import.meta.url), "utf8");
  assert.doesNotMatch(bell + feed, /refetchInterval/);
  assert.match(feed, /installFeedRefreshTriggers\(/);
  assert.doesNotMatch(bell + feed, /approvals:refresh/);
  assert.equal(bell.match(/reloadNotificationFeed\(queryClient\)/g)?.length, 1, "a failed mark-read re-reads the feed");
  assert.equal(feed.match(/reloadNotificationFeed\(queryClient\)/g)?.length, 1, "and so does the resync");
  assert.equal(feed.match(/invalidateQueries\(\{ queryKey: \[FEED_KEY, event\.user_id\] \}\)/g)?.length, 1,
    "plus a ledger that can't reproduce the feed (a reload event or overflow)");
});
