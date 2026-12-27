import assert from "node:assert/strict";
import test from "node:test";
import { MAX_NOTIFICATION_HISTORY, useNotificationStore } from "./useNotificationStore";

const store = () => useNotificationStore.getState();

test("lifecycle replacement preserves ordered immutable receipts", () => {
  store().clear();
  const opts = { dedupeKey: "delivery", replace: true };
  const id = store().notify("Queued", opts);
  const first = store().history[0];
  store().notify("Sending", opts);
  store().notify("Delivered", { ...opts, tone: "success" });
  assert.equal(store().notifications.length, 1);
  assert.equal(store().notifications[0].id, id);
  assert.equal(store().notifications[0].count, 1);
  assert.deepEqual(store().history.map((n) => n.message), ["Queued", "Sending", "Delivered"]);
  assert.equal(first.message, "Queued");
  assert.equal(new Set(store().history.map((n) => n.sequence)).size, 3);
});

test("history-only lifecycle keeps one identity without creating a second toast", () => {
  store().clear();
  const opts = { dedupeKey: "ops-job:job-1", source: "ops", replace: true, historyOnly: true };
  const id = store().notify("Queued", opts);
  store().notify("Running", opts);
  store().notify("Succeeded", { ...opts, tone: "success", action: { label: "Details", href: "/ops/approvals?job=job-1" } });
  assert.equal(store().notifications.length, 0);
  assert.deepEqual(store().history.map((event) => event.message), ["Queued", "Running", "Succeeded"]);
  assert.ok(store().history.every((event) => event.id === id && event.count === 1));
  assert.equal(store().history.at(-1)?.action?.href, "/ops/approvals?job=job-1");
});

test("lifecycle replacement drops stale cancel actions but keeps ordinary dedupe actions", () => {
  store().clear();
  const action = { label: "Cancel", onClick: () => {} };
  store().notify("Queued", { dedupeKey: "delivery", replace: true, action });
  store().notify("Still queued", { dedupeKey: "delivery" });
  assert.equal(store().notifications[0].action, action);
  store().notify("Started", { dedupeKey: "delivery", replace: true });
  assert.equal(store().notifications[0].action, undefined);
  assert.equal(store().history.length, 2, "the repeat updated its row; the transition kept its own (TASK-3708)");
});

test("dismissal and live stack eviction cannot erase event history", () => {
  store().clear();
  for (let i = 0; i < 12; i++) store().notify(`Event ${i}`);
  assert.equal(store().notifications.length, 5);
  assert.equal(store().history.length, 12);
  store().dismiss(store().notifications[0].id);
  assert.equal(store().notifications.length, 4);
  assert.equal(store().history.length, 12);
});

test("imperative updates append a receipt and preserve action semantics", () => {
  store().clear();
  const action = { label: "View", onClick: () => {} };
  const id = store().notify("Saving", { action });
  store().update(id, { message: "Saved", tone: "success" });
  assert.deepEqual(store().history.map((n) => n.message), ["Saving", "Saved"]);
  assert.equal(store().notifications[0].action, action);
  store().update("missing", { message: "Ignored" });
  assert.equal(store().history.length, 2);
});

test("history is bounded and clear removes both live and historical state", () => {
  store().clear();
  for (let i = 0; i < MAX_NOTIFICATION_HISTORY + 20; i++) store().notify(`Event ${i}`);
  assert.equal(store().history.length, MAX_NOTIFICATION_HISTORY);
  assert.equal(store().history[0].message, "Event 20");
  const sequences = store().history.map((n) => n.sequence);
  assert.ok(sequences.every((value, i) => i === 0 || value > sequences[i - 1]));
  store().clear();
  assert.equal(store().history.length, 0);
  assert.equal(store().notifications.length, 0);
});

test("wall-clock expiry removes hidden timed notices but preserves sticky notices and history", () => {
  store().clear();
  for (let i = 0; i < 4; i++) store().notify(`Timed ${i}`, { durationMs: 100 });
  store().notify("Sticky failure", { durationMs: null });
  const latest = Math.max(...store().notifications.map((n) => n.createdAt));
  store().expire(latest + 100);
  assert.deepEqual(store().notifications.map((n) => n.message), ["Sticky failure"]);
  assert.equal(store().history.length, 5);
});

test("stale expiry checks cannot remove a lifecycle replacement with a later deadline", () => {
  store().clear();
  const id = store().notify("Queued", { dedupeKey: "delivery", durationMs: 100 });
  const queued = store().notifications[0];
  store().notify("Working", { dedupeKey: "delivery", replace: true, durationMs: 120_000 });
  store().expire(queued.createdAt + 100);
  assert.equal(store().notifications[0].id, id);
  assert.equal(store().notifications[0].message, "Working");
  const working = store().notifications[0];
  store().expire(working.createdAt + 120_000);
  assert.equal(store().notifications.length, 0);
  assert.equal(store().history.length, 2);
});

test("deadline is inclusive and checks before it retain the exact state", () => {
  store().clear();
  store().notify("Timed", { durationMs: 100 });
  const before = store();
  store().expire(before.notifications[0].createdAt + 99);
  assert.equal(store(), before);
  store().expire(before.notifications[0].createdAt + 100);
  assert.equal(store().notifications.length, 0);
});

test("a notice with a button stays 10 seconds unless its caller says otherwise (TASK-4305)", () => {
  store().clear();
  const action = { label: "Undo", onClick: () => {} };
  const last = () => store().notifications.at(-1)!;
  store().notify("Saved", { tone: "success" });
  assert.equal(last().durationMs, 4000);
  for (const tone of ["info", "success", "warning", "error"] as const) {
    store().notify("Archived", { tone, action });
    assert.equal(last().durationMs, 10_000);
  }
  store().notify("Brief", { action, durationMs: 100 });
  assert.equal(last().durationMs, 100);
  store().notify("Sticky", { action, durationMs: null });
  assert.equal(last().durationMs, null);

  store().notify("Queued", { dedupeKey: "job", action });
  store().notify("Queued again", { dedupeKey: "job" });
  assert.equal(last().durationMs, 10_000, "a repeat keeps its button, so it keeps the longer time");
  store().notify("Done", { dedupeKey: "job", replace: true, tone: "success" });
  assert.equal(last().durationMs, 4000, "a replacement without a button does not");
});

test("ordinary repeated notices keep their live count and one Events row (TASK-3708)", () => {
  store().clear();
  store().notify("Offline", { dedupeKey: "network" });
  store().notify("Offline", { dedupeKey: "network" });
  assert.equal(store().notifications[0].count, 2);
  assert.equal(store().history.length, 1);
  assert.equal(store().history[0].count, 2);
});

const receipt = (id: string, over: Record<string, unknown> = {}) => ({
  id, kind: "ops.job", source: "system", summary: `event ${id}`, tone: "info" as const,
  user_id: "alice", created_at: `2026-10-29T12:00:0${id}Z`, ...over,
});

test("system events: deduped by server id, ordered by time, scoped to the user (TASK-1745)", () => {
  store().clear();
  store().resetSystemScope("alice");
  store().ingestSystemEvents([receipt("2"), receipt("1")], { cursor: "2" });
  store().ingestSystemEvents([receipt("2"), receipt("3", { user_id: "bob" })], { live: true });
  assert.deepEqual(store().history.map((e) => e.serverEventId), ["1", "2"]);
  assert.equal(store().notifications.length, 0, "a replayed receipt never toasts");
  assert.equal(store().systemHistory.cursor, "2");
});

test("system events: live receipts toast once and never move the cursor; ops stays history-only", () => {
  store().clear();
  store().resetSystemScope("alice");
  store().ingestSystemEvents([receipt("9")], { cursor: "9" });
  store().ingestSystemEvents([receipt("10")], { live: true });
  store().ingestSystemEvents([receipt("11", { source: "ops" })], { live: true });
  assert.deepEqual(store().notifications.map((n) => n.serverEventId), ["10"]);
  assert.equal(store().systemHistory.cursor, "9");
  store().ingestSystemEvents([], { cursor: "10" });
  assert.equal(store().systemHistory.cursor, "10", "ids compare numerically, not as text");
});

test("TASK-1786: live delivery and approval receipts log to Events but never toast", () => {
  store().clear();
  store().resetSystemScope("alice");
  store().ingestSystemEvents([
    receipt("4", { kind: "inter_bot_delivery", source: "delivery", summary: "codex → codex · queued" }),
    receipt("5", { kind: "approval", source: "approval" }),
  ], { live: true });
  assert.equal(store().notifications.length, 0);
  assert.deepEqual(store().history.map((e) => e.serverEventId), ["4", "5"]);
});

test("system events: a user switch drops server receipts but keeps local notices", () => {
  store().clear();
  store().resetSystemScope("alice");
  store().notify("local");
  store().ingestSystemEvents([receipt("1")], { cursor: "1" });
  store().resetSystemScope("bob");
  assert.deepEqual(store().history.map((e) => e.message), ["local"]);
  assert.deepEqual(store().systemHistory, { status: "loading", userId: "bob", cursor: null });
});

test("system events: a ledger read replaces ops poll fallback rows; a user switch drops them (TASK-1745 B1)", () => {
  store().clear();
  store().resetSystemScope("alice");
  const fallback = { dedupeKey: "ops-job:j1", replace: true, historyOnly: true, source: "ops" };
  store().notify("restart · running", fallback);
  store().notify("local");
  store().ingestSystemEvents([receipt("1", { source: "ops", summary: "restart · succeeded" })], { cursor: "1" });
  assert.deepEqual(store().history.map((e) => e.message).sort(), ["local", "restart · succeeded"]);
  store().notify("restart · running", { ...fallback, dedupeKey: "ops-job:j2" });
  store().ingestSystemEvents([receipt("2")], { live: true });
  assert.ok(store().history.some((e) => e.dedupeKey === "ops-job:j2"), "a live frame is not a ledger read");
  store().resetSystemScope("bob");
  assert.deepEqual(store().history.map((e) => e.message), ["local"]);
});
