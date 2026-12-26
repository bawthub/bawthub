import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { useNotificationStore, type PersistedToastRow } from "@/lib/notifications/useNotificationStore";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { reloadNotificationFeed, watchPersistedToasts } from "./notificationFeedStore";

const store = () => useNotificationStore.getState();
const row = (over: Partial<PersistedToastRow> = {}): PersistedToastRow => ({
  id: "row-1", botId: "gavel", title: "gavel · Provider credit/limit", body: "gavel: provider credit or usage limit reached.",
  createdAt: "2026-12-21T18:00:00.000Z",
  metadata: { type: "toast", tone: "warning", source: "Provider quota", dedupeKey: "provider-quota:gavel", count: 3, lastAt: Date.parse("2026-12-21T18:10:00.000Z") },
  ...over,
});

beforeEach(() => store().clear());

test("any dedupeKey notice keeps one Events row across repeats (TASK-3708)", () => {
  store().notify("Offline", { dedupeKey: "network", tone: "warning" });
  store().notify("Something else");
  store().notify("Still offline", { dedupeKey: "network", tone: "warning" });
  const rows = store().history.filter((e) => e.dedupeKey === "network");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].message, "Still offline");
  assert.equal(rows[0].count, 2);
  assert.equal(store().history.at(-1)?.dedupeKey, "network", "the updated row is the newest");
});

test("persisted toast rows refill Events after a reload, once, and are dropped on user switch", () => {
  store().ingestPersistedToasts([row(), row({ id: "row-2", metadata: { type: "bot_reply" } })]);
  assert.equal(store().history.length, 1);
  const event = store().history[0];
  assert.equal(event.dedupeKey, "provider-quota:gavel");
  assert.equal(event.tone, "warning");
  assert.equal(event.count, 3);
  assert.equal(event.createdAt, Date.parse("2026-12-21T18:10:00.000Z"));
  store().ingestPersistedToasts([row()]);
  assert.equal(store().history.length, 1, "re-reading the same row adds nothing");
  store().notify("again", { dedupeKey: "provider-quota:gavel", historyOnly: true });
  assert.equal(store().history.length, 1, "a live repeat updates the hydrated row");
  assert.equal(store().history[0].count, 4);
  store().resetSystemScope("other-user");
  assert.equal(store().history.filter((e) => e.persistedRowId).length, 0);
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const ids = () => store().history.map((e) => e.persistedRowId ?? e.id);

/** A feed the bell shows (or not), with Events watching it. */
function watched(t: { mock: { method: typeof import("node:test").mock.method } }, items: unknown[]) {
  const server = { items, reads: 0, down: false };
  t.mock.method(globalThis, "fetch", async () => {
    server.reads += 1;
    if (server.down) throw new Error("down");
    return Response.json({ items: server.items, unreadByBot: {} });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const off = watchPersistedToasts(client, "u", (rows) => store().ingestPersistedToasts(rows));
  const showBell = () => new QueryObserver(client, {
    queryKey: ["bot-reply-notifications", "u"], staleTime: Infinity,
    queryFn: async () => (await fetch("/api/notifications")).json(),
  }).subscribe(() => {});
  return { server, client, off, showBell };
}

test("Events takes only toast rows from the bell's own feed read", async (t) => {
  const { server, client, off, showBell } = watched(t, [row(), row({ id: "x", metadata: null })]);
  await settle();
  const hide = showBell();
  await settle();
  assert.deepEqual(ids(), ["row-1"]);
  assert.equal(server.reads, 1, "one read, kept for the bell");
  hide(); off(); client.clear();
});

test("a toast saved while the tab was offline reaches Events with the resync's one read", async (t) => {
  const { server, client, off, showBell } = watched(t, [row()]);
  await settle();
  const hide = showBell();
  const missed = row({ id: "row-2", metadata: { type: "toast", dedupeKey: "provider-quota:other", lastAt: Date.parse("2026-12-21T19:00:00.000Z") } });
  server.items = [missed, row()];
  reloadNotificationFeed(client);
  await settle();
  assert.deepEqual(ids(), ["row-1", "row-2"]);
  assert.equal(server.reads, 2, "the resync's read, not a second one for Events");
  hide(); off(); client.clear();
});

test("with the bell off the page, Events catches up when the bell next reads", async (t) => {
  const { server, client, off, showBell } = watched(t, [row()]);
  await settle();
  server.items = [row({ id: "row-2", metadata: { type: "toast", dedupeKey: "k2" } }), row()];
  reloadNotificationFeed(client);
  await settle();
  assert.equal(server.reads, 1);
  const hide = showBell();
  await settle();
  assert.equal(ids().includes("row-2"), true);
  assert.equal(server.reads, 2);
  hide(); off(); client.clear();
});

test("a live frame or a failed read adds nothing, and nothing arrives after leaving", async (t) => {
  const { server, client, off } = watched(t, []);
  await settle();
  client.setQueryData(["bot-reply-notifications", "u"], { items: [row()], unreadByBot: {} });
  assert.deepEqual(ids(), []);
  const hide = new QueryObserver(client, { queryKey: ["bot-reply-notifications", "u"], staleTime: Infinity }).subscribe(() => {});
  server.down = true;
  reloadNotificationFeed(client);
  await settle();
  assert.deepEqual(ids(), []);
  off();
  Object.assign(server, { down: false, items: [row()] });
  reloadNotificationFeed(client);
  await settle();
  assert.deepEqual(ids(), []);
  hide(); client.clear();
});

test("a re-read never doubles a notice this tab raised, and moves one that repeated elsewhere", () => {
  const plain = store().notify("Saved", { historyOnly: true });
  const at = store().history[0].createdAt;
  store().ingestPersistedToasts([row({ id: "saved", turnId: `toast-${plain}`, metadata: { type: "toast", lastAt: at } })]);
  assert.equal(store().history.length, 1, "matched by the notice id it was saved under");

  const id = store().notify("Limit reached", { dedupeKey: "provider-quota:gavel", historyOnly: true });
  store().ingestPersistedToasts([row({ metadata: { type: "toast", dedupeKey: "provider-quota:gavel", count: 4, lastAt: at + 60_000 } })]);
  const repeats = store().history.filter((e) => e.dedupeKey === "provider-quota:gavel");
  assert.deepEqual(repeats.map((e) => [e.id, e.count, e.createdAt]), [[id, 4, at + 60_000]]);
});
