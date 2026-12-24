import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import NotificationFeed from "../notifications/NotificationFeed";
import { useNotificationStore } from "../notifications/useNotificationStore";
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { recordOpsJobEvents, type ObservedOpsJob } from "./opsJobNotifications";
import OpsJobsStrip from "./OpsJobsStrip";
import { opsStripRows } from "./opsStrip";

const stripHtml = (jobs: OpsJob[], outcome: OpsJob | null = null) => {
  const client = new QueryClient();
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(MemoryRouter, null,
      createElement(OpsJobsStrip, { rows: opsStripRows(jobs, outcome), now: Date.parse("2026-10-29T20:55:52Z") }))));
  client.clear(); // Its cache timers would keep the test process alive.
  return html;
};
const text = (html: string) => html.replace(/<[^>]*>/g, "");

const store = () => useNotificationStore.getState();
const base: OpsJob = {
  id: "job-42", operation: "bawthub.restart-frontend", state: "queued", args: {},
  terminal: false, submitted_at: "2026-10-29T20:53:52Z", finished_at: null,
  exit_code: null, error_text: null, caller: { bot_id: "vex" },
};

test("queued → running → succeeded creates one banner and ordered Events receipts", () => {
  store().clear();
  const seen = new Map<string, ObservedOpsJob>();
  assert.equal(recordOpsJobEvents([base], seen), null);
  assert.equal(recordOpsJobEvents([{ ...base, state: "running" }], seen), null);
  const finished = { ...base, state: "succeeded", terminal: true, finished_at: "2026-10-29T20:54:10Z" };
  assert.equal(recordOpsJobEvents([finished], seen)?.id, base.id);
  assert.equal(recordOpsJobEvents([finished], seen), null);
  // A late response for the earlier poll must not resurrect the running event.
  assert.equal(recordOpsJobEvents([{ ...base, state: "running" }], seen), null);
  assert.equal(store().notifications.length, 0); // The sticky banner is the one live surface, not a second toast.
  assert.deepEqual(store().history.map((event) => event.tone), ["info", "info", "success"]);
  assert.ok(store().history.every((event) => event.source === "ops" && event.dedupeKey === "ops-job:job-42"));
  assert.equal(new Set(store().history.map((event) => event.id)).size, 1);
  const html = renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(NotificationFeed, { history: store().history, notifications: store().notifications, onDismiss: () => {} })));
  assert.match(html, /dev web app restart/);
  assert.match(html, /by vex/);
  assert.match(html, /href="\/ops\/approvals\?tab=operations&amp;job=job-42"/);
  assert.equal((html.match(/data-event-sequence=/g) ?? []).length, 3);
});

test("a job first observed as terminal still records its outcome once", () => {
  store().clear();
  const seen = new Map<string, ObservedOpsJob>();
  const failed = { ...base, state: "failed", terminal: true, finished_at: "2026-10-29T20:54:10Z" };
  assert.equal(recordOpsJobEvents([failed], seen)?.id, base.id);
  assert.equal(recordOpsJobEvents([failed], seen), null);
  assert.deepEqual(store().history.map((event) => event.tone), ["error"]);
  assert.equal(recordOpsJobEvents([{ ...base, id: "job-43", state: "failed", terminal: true }], seen)?.id, "job-43");
});

test("release phase changes produce real lifecycle receipts rather than a premature build success", () => {
  store().clear();
  const seen = new Map<string, ObservedOpsJob>();
  const parent = { ...base, state: "succeeded", terminal: true };
  for (const state of ["building", "build_complete", "awaiting_deploy_approval", "deploying"]) {
    assert.equal(recordOpsJobEvents([{ ...parent, release: { id: "r1", state, terminal: false } }], seen), null);
  }
  const failed = { ...parent, release: { id: "r1", state: "deploy_failed_restored", terminal: true } };
  assert.equal(recordOpsJobEvents([failed], seen)?.id, parent.id);
  assert.deepEqual(store().history.map((event) => event.tone), ["info", "info", "info", "info", "error"]);
});

test("release receipts track preflight, dispatch and build recovery without imposing a linear job order", () => {
  store().clear();
  const seen = new Map<string, ObservedOpsJob>();
  const states = ["preflight", "dispatching_build", "building", "build_partial", "recovering", "building"];
  for (const state of states) {
    const row = { ...base, state: "running", release: { id: "r1", state, terminal: false } };
    assert.equal(recordOpsJobEvents([row], seen), null);
    assert.equal(recordOpsJobEvents([row], seen), null); // An identical poll is not a new receipt.
    assert.equal(seen.get(base.id)?.state, state);
  }
  assert.equal(store().history.length, states.length);
  assert.ok(store().history.every((event) => event.tone === "info"));
});

test("strip: a release awaiting approval shows amber waiting and links the approval, with no dismiss control", () => {
  const html = stripHtml([{ ...base, operation: "bawthub.release-prod", release: { id: "r1", state: "awaiting_deploy_approval", terminal: false } }]);
  assert.match(html, /Release prod/);
  assert.match(html, /awaiting deploy approval/);
  assert.match(html, /lucide-clock/);
  assert.match(html, /2:00/);
  assert.equal(opsStripRows([{ ...base, release: { id: "r1", state: "awaiting_deploy_approval", terminal: false } }], null)[0].href, "/ops/approvals?tab=pending");
  assert.doesNotMatch(html, /Dismiss|aria-label="Close/);
  assert.match(html, /data-ops-jobs-strip/);
  assert.match(html, /height:var\(--ops-row-height, 36px\)/); // exactly the row pages make room for
});

test("strip: build/deploy/failure phases and the authoritative error, never a generic running", () => {
  for (const [state, terminal, label] of [
    ["building", false, "building"], ["build_complete", false, "build verified"], ["deploying", false, "deploying"],
    ["build_failed_safe", true, "build failed safely"], ["deployed", true, "deployed"],
  ] as const) {
    const job = { ...base, state: "running", error_text: "Stale parent failure", release: { id: "r1", state, terminal, error_text: state === "build_failed_safe" ? "Receipt mismatch" : null } };
    const html = terminal ? stripHtml([job], job) : stripHtml([job]);
    assert.ok(html.includes(label), label);
    assert.doesNotMatch(html, / · running/);
    assert.doesNotMatch(html, /Stale parent failure/);
    if (state === "build_failed_safe") assert.match(html, /Receipt mismatch/);
  }
});

test("strip: several jobs collapse to one summary row; nothing running renders nothing", () => {
  const jobs = [
    { ...base, id: "a", operation: "bawthub.run-tests", state: "running", submitted_at: "2026-10-29T20:53:38Z" },
    { ...base, id: "b", operation: "llm-bawt.restart-bridge", args: { bridge: "claude-code-bridge" }, state: "quiescing", submitted_at: "2026-10-29T20:55:11Z" },
    { ...base, id: "c", operation: "bawthub.release-prod", release: { id: "r", state: "awaiting_deploy_approval", terminal: false } },
  ];
  const html = stripHtml(jobs);
  assert.match(text(html), /2 running · 1 waiting/);
  assert.match(html, /3 jobs/);
  assert.match(html, /title="run tests, release prod, Claude and Codex bots restart"/);
  assert.equal(stripHtml([]), "");
  assert.equal(stripHtml([{ ...base, state: "succeeded", terminal: true }]), "", "a finished job only shows while it lingers");
});

test("strip: a job queued for a slot counts as waiting, not running (TASK-2862)", () => {
  const testRun = { ...base, operation: "llm-bawt.test-run", args: { suite: "focused" } };
  const jobs = [
    ...["a", "b", "c", "d"].map((id) => ({ ...testRun, id, state: "running", submitted_at: "2026-10-29T20:53:38Z" })),
    ...["e", "f"].map((id) => ({ ...testRun, id, state: "queued", submitted_at: "2026-10-29T20:55:00Z" })),
  ];
  const rows = opsStripRows(jobs, null);
  assert.deepEqual(rows.map((row) => row.tone), ["running", "running", "running", "running", "waiting", "waiting"]);
  assert.deepEqual(rows.slice(4).map((row) => [row.waitingFor, row.phase, row.action]), [["slot", "waiting for a slot", "Details"], ["slot", "waiting for a slot", "Details"]]);
  const html = stripHtml(jobs);
  assert.match(text(html), /4 running · 2 waiting/);
  assert.doesNotMatch(html, /6 running/);
  // Only queued jobs: no "0 running".
  assert.match(stripHtml(jobs.slice(4)), /2 waiting/);
  assert.doesNotMatch(stripHtml(jobs.slice(4)), /0 running/);
});
