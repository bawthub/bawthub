import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { recordOpsJobEvents, type ObservedOpsJob } from "../system/opsJobNotifications";
import OpsJobHistorySection from "./OpsJobHistorySection";
import { MAX_RECENT_OPS_BELL_ENTRIES, opsBellEntries } from "./opsBellEntries";
import { MAX_NOTIFICATION_HISTORY, useNotificationStore } from "./useNotificationStore";

const store = () => useNotificationStore.getState();
const base: OpsJob = {
  id: "job-2087", operation: "llm-bawt.restart-app", state: "queued", args: {},
  terminal: false, submitted_at: "2026-11-06T02:00:00Z", finished_at: null,
  exit_code: null, error_text: null, caller: { bot_id: "vex" },
};
const entries = () => opsBellEntries(store().history, store().observedOpsJobs);
const markup = () => renderToStaticMarkup(createElement(MemoryRouter, null,
  createElement(OpsJobHistorySection, { entries: entries(), onNavigate: () => {} })));
const receipt = (id: string, summary: string, tone: "info" | "success" = "info") => ({
  id, kind: "ops.job", source: "ops", user_id: "operator", subject_type: "ops_job",
  subject_id: base.id, summary, tone, created_at: `2026-11-06T02:00:0${id}Z`,
});

for (const status of ["ready", "unsupported"] as const) {
  test(`${status}: bell stays current queued → running → terminal, without a toast or history rewrite`, () => {
    store().clear(); store().resetSystemScope("operator"); store().setSystemHistoryStatus(status);
    const seen = new Map<string, ObservedOpsJob>();
    if (status === "ready") store().ingestSystemEvents([receipt("1", "app restart · queued")]);
    recordOpsJobEvents([base], seen);
    const original = store().history[0];
    assert.equal(entries().length, 1);
    assert.match(entries()[0].summary, /waiting for a slot/);
    recordOpsJobEvents([{ ...base, state: "running" }], seen);
    assert.equal(entries().length, 1);
    assert.match(entries()[0].summary, /restarting/);
    assert.match(markup(), /href="\/ops\/approvals\?tab=operations&amp;job=job-2087"/);
    const terminal = { ...base, state: "succeeded", terminal: true, finished_at: "2026-11-06T02:02:00Z" };
    recordOpsJobEvents([terminal], seen);
    recordOpsJobEvents([base], seen); // A late poll cannot regress the terminal projection.
    recordOpsJobEvents([], seen); // Completed job no longer in live polling.
    assert.equal(entries().length, 1);
    assert.match(entries()[0].summary, /succeeded/);
    assert.equal(entries()[0].tone, "success");
    assert.equal(entries()[0].active, false);
    assert.equal(store().notifications.length, 0);
    assert.equal(store().history[0], original, "immutable receipt retained");
    assert.equal(store().history.length, status === "ready" ? 1 : 3);
    assert.match(markup(), /succeeded/);
  });
}

test("same-state quiesce progress updates the bell but not Events; stale ordinary phases cannot regress", () => {
  store().clear(); store().setSystemHistoryStatus("ready");
  const seen = new Map<string, ObservedOpsJob>();
  const quiesce = (drained: number): OpsJob => ({
    ...base, state: "quiescing", quiesce: {
      scope: { all_agents: true }, gate_id: 1, deadline_at: null, open_deadline_at: null,
      fence: null, receipt: {}, receipt_callback: null, members: [],
      phase: { name: "draining", since: null, total: 3, drained, observed_at: null },
    },
  });
  recordOpsJobEvents([quiesce(0)], seen);
  assert.match(entries()[0].summary, /waiting on 3 bot turns/);
  recordOpsJobEvents([quiesce(2)], seen);
  assert.match(entries()[0].summary, /waiting on 1 bot turn/);
  recordOpsJobEvents([base], seen);
  assert.match(entries()[0].summary, /waiting on 1 bot turn/);
  assert.equal(store().history.length, 0);
});

test("release approval remains active despite successful parent; bell links Review approval then terminal Details", () => {
  store().clear(); store().setSystemHistoryStatus("ready");
  store().ingestSystemEvents([receipt("2", "parent build succeeded", "success")]);
  const seen = new Map<string, ObservedOpsJob>();
  const parent = { ...base, state: "succeeded", terminal: true };
  recordOpsJobEvents([{ ...parent, release: { id: "r1", state: "awaiting_deploy_approval", terminal: false } }], seen);
  assert.equal(entries().length, 1);
  assert.equal(entries()[0].active, true);
  assert.match(entries()[0].summary, /awaiting deploy approval/);
  assert.match(markup(), /href="\/ops\/approvals\?tab=pending"/);
  assert.match(markup(), /Review approval/);
  recordOpsJobEvents([{ ...parent, release: { id: "r1", state: "deployed", terminal: true } }], seen);
  assert.equal(entries()[0].tone, "success");
  assert.match(entries()[0].summary, /deployed/);
  assert.equal(entries()[0].action.label, "Details");
  assert.doesNotMatch(markup(), /Review approval/);
});

test("history-only reload deduplicates durable identities, finds Details, and ignores non-ops subjects", () => {
  store().clear(); store().resetSystemScope("operator");
  store().ingestSystemEvents([
    receipt("2", "app restart · succeeded", "success"),
    receipt("1", "app restart · queued"),
    { ...receipt("3", "other subject"), subject_type: "delivery" },
  ]);
  assert.equal(entries().length, 1);
  assert.match(entries()[0].summary, /succeeded/);
  assert.match(markup(), /Details/);
  assert.match(markup(), /job=job-2087/);
});

test("cache is bounded, active jobs sort first, and user reset/clear removes projections", () => {
  store().clear(); store().setSystemHistoryStatus("ready");
  const seen = new Map<string, ObservedOpsJob>();
  recordOpsJobEvents(Array.from({ length: MAX_NOTIFICATION_HISTORY + 5 }, (_, i) => ({
    ...base, id: `job-${i}`, state: "succeeded", terminal: true,
  })), seen);
  assert.equal(store().observedOpsJobs.length, MAX_NOTIFICATION_HISTORY);
  assert.equal(entries().length, MAX_RECENT_OPS_BELL_ENTRIES);
  assert.equal(store().observedOpsJobs[0].id, "job-5");
  recordOpsJobEvents([base], seen);
  assert.equal(entries()[0].id, base.id);
  assert.equal(entries().length, MAX_RECENT_OPS_BELL_ENTRIES + 1);
  assert.match(markup(), /All events/);
  store().resetSystemScope("other");
  assert.equal(entries().length, 0);
  recordOpsJobEvents([base], new Map());
  store().clear();
  assert.equal(entries().length, 0);
});

test("unchanged polls do not publish new store state, and scope reset repopulates without replaying outcomes", () => {
  store().clear(); store().resetSystemScope(null);
  const seen = new Map<string, ObservedOpsJob>();
  const finished = { ...base, state: "succeeded", terminal: true };
  assert.ok(recordOpsJobEvents([finished], seen));
  const previous = store();
  assert.equal(recordOpsJobEvents([{ ...finished }], seen), null);
  assert.equal(store(), previous);
  store().resetSystemScope("operator");
  assert.equal(recordOpsJobEvents([finished], seen), null);
  assert.equal(entries().length, 1);
  assert.equal(store().history.length, 0);
});
