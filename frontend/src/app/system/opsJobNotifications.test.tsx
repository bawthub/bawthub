import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import NotificationFeed from "../notifications/NotificationFeed";
import { useNotificationStore } from "../notifications/useNotificationStore";
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { recordOpsJobEvents, type ObservedOpsJob } from "./opsJobNotifications";
import { OperationBannerView } from "./SystemStatusBanners";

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
  assert.match(html, /frontend restart/);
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

test("release banner renders waiting without spinning or runtime claim and links to the existing approval surface", () => {
  const html = renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(OperationBannerView, {
      job: { ...base, operation: "bawthub.release-prod", release: { id: "r1", state: "awaiting_deploy_approval", terminal: false } },
      now: Date.parse("2026-10-29T20:55:52Z"), onDismiss: () => {},
    })));
  assert.match(html, /awaiting deploy approval/);
  assert.match(html, /total elapsed <\/span>2m 0s/); // "total elapsed" is desktop-only; mobile shows just the time
  assert.match(html, /Review<span class="hidden sm:inline">\u00a0approval<\/span>/); // "Review" on mobile
  assert.match(html, /href="\/ops\/approvals\?tab=pending"/);
  assert.doesNotMatch(html, /animate-spin| · running|runtime/i);
  // TASK-2003: one compact row; the summary truncates with its full text in the tooltip.
  assert.match(html, /flex-nowrap/);
  assert.doesNotMatch(html, /flex-wrap /);
  assert.match(html, /class="min-w-0 flex-1 truncate" title="[^"]*awaiting deploy approval · by /);
  assert.doesNotMatch(html, /text-caption/, "readable text, not caption");
});

test("release banner displays actual build/deploy/failure phases and authoritative error, not generic running", () => {
  for (const [state, terminal, label] of [
    ["building", false, "building"], ["build_complete", false, "build verified"], ["deploying", false, "deploying"],
    ["build_failed_safe", true, "build failed safely"], ["deployed", true, "deployed"],
  ] as const) {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null,
      createElement(OperationBannerView, {
        job: { ...base, state: "running", error_text: "Stale parent failure", release: { id: "r1", state, terminal, error_text: state === "build_failed_safe" ? "Receipt mismatch" : null } },
        now: Date.parse("2026-10-29T20:55:52Z"), onDismiss: () => {},
      })));
    assert.ok(html.includes(label));
    assert.doesNotMatch(html, / · running/);
    assert.match(html, /href="\/ops\/approvals\?tab=operations&amp;job=job-42"/);
    assert.doesNotMatch(html, /Stale parent failure/);
    if (state === "build_failed_safe") assert.match(html, /Receipt mismatch/);
    if (terminal) assert.match(html, /finished/);
  }
});
