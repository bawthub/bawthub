import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { useNotificationStore, type PersistedToastRow } from "./useNotificationStore";
import { loadPersistedToasts } from "./useSystemEventHistory";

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

test("loadPersistedToasts keeps only toast rows and never throws", async () => {
  const ok = (async () => new Response(JSON.stringify({ items: [row(), row({ id: "x", metadata: null })] }))) as typeof fetch;
  assert.deepEqual((await loadPersistedToasts("u", undefined, ok)).map((r) => r.id), ["row-1"]);
  const bad = (async () => { throw new Error("down"); }) as typeof fetch;
  assert.deepEqual(await loadPersistedToasts("u", undefined, bad), []);
});
