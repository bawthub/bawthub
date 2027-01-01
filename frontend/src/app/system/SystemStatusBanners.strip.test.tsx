import assert from "node:assert/strict";
import { after, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { OpsJob } from "@/lib/opsApi";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";
import SystemStatusBanners from "./SystemStatusBanners";
import { OPS_STRIP_OFFSET_VAR } from "./opsStrip";

const window = new Window({ url: "http://localhost/tools" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  MutationObserver: { configurable: true, value: window.MutationObserver },
  Node: { configurable: true, value: window.Node },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
notifyManager.setScheduler(callback => callback());
after(() => window.happyDOM.abort());

const job: OpsJob = {
  id: "strip-2702", operation: "llm-bawt.restart-app", state: "running", args: { task_id: "TASK-12" },
  terminal: false, submitted_at: "2026-11-06T02:00:00Z", finished_at: null,
  exit_code: null, error_text: null, caller: { bot_id: "vex" },
};
const testJob: OpsJob = { ...job, id: "strip-tests", operation: "bawthub.test-run" };

test("mounts before the jobs query has data without a render loop (TASK-2831 #301)", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Fixture must never call the backend"); });
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  client.setQueryData(["system-freeze"], { frozen: false, supported: true, maxTtlSeconds: 43200, canManage: false, freezes: [] });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  // React 19 reports an uncaught render error instead of throwing it from act.
  const errors: unknown[] = [];
  const root = createRoot(host, { onUncaughtError: error => { errors.push(error); } });
  try {
    // No ["ops-live-jobs"] data: before the fix every render returned a fresh
    // `[]`, the render-time jobs comparison set state each time, and React threw.
    await act(async () => root.render(
      <QueryClientProvider client={client}><MemoryRouter><SystemStatusBanners /><span data-sentinel /></MemoryRouter></QueryClientProvider>,
    ));
    // Any later render while the jobs data is still missing (here the freeze
    // status arriving) is what looped: the first render's state holds the same `[]`.
    await act(async () => client.setQueryData(["system-freeze"], {
      frozen: false, supported: true, maxTtlSeconds: 43200, canManage: true, freezes: [],
    }));
    assert.equal(errors.length, 0, errors.map(String).join("\n"));
    assert.ok(host.querySelector("[data-sentinel]"));
    assert.ok(host.querySelector("[data-ops-jobs-strip]") === null);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("mounted strip: docks with the freeze row, expands to every job, publishes its offset, and has no dismiss", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Fixture must never call the backend"); });
  const store = useNotificationStore.getState();
  store.clear(); store.resetSystemScope("fixture-user"); store.setSystemHistoryStatus("ready");
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  client.setQueryData(["ops-live-jobs"], { jobs: [job] });
  client.setQueryData(["system-freeze"], {
    frozen: true, supported: true, maxTtlSeconds: 43200, canManage: false,
    freezes: [{
      gateId: 7, actor: "operator", reason: "fixture freeze", mine: false, admitUser: false,
      scope: { allAgents: true, bots: [], backends: [] },
      createdAt: "2026-11-06T02:00:00Z", expiresAt: "2099-11-06T02:00:00Z",
    }],
  });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const html = document.documentElement;
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}><MemoryRouter><SystemStatusBanners /></MemoryRouter></QueryClientProvider>,
    ));
    const strip = host.querySelector<HTMLElement>("[data-ops-jobs-strip]");
    assert.ok(strip);
    // TASK-3250: the restart is its own banner row, not an ops-strip item.
    assert.match(host.querySelector(`[data-system-restart-row="${job.id}"]`)?.textContent ?? "", /Restarting the chat server \(llm-bawt\)/);
    assert.ok(strip.querySelector("button[aria-expanded]:not([data-freeze-summary])") === null, "no jobs header for a lone restart");
    assert.match(host.textContent ?? "", /System frozen/);
    assert.ok(host.querySelector('button[aria-label^="Dismiss "]') === null);
    assert.notEqual(html.style.getPropertyValue(OPS_STRIP_OFFSET_VAR), "");

    await act(async () => client.setQueryData(["ops-live-jobs"], {
      jobs: [job, testJob, { ...testJob, id: "other", args: {} }],
    }));
    assert.match(strip.textContent ?? "", /2 running/);
    assert.ok(host.querySelector(`[data-system-restart-row="${job.id}"]`), "the restart row stays beside the jobs");
    const toggle = strip.querySelector<HTMLButtonElement>("button[aria-expanded]:not([data-freeze-summary])");
    assert.ok(toggle);
    await act(async () => toggle.click());
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    assert.match(host.querySelector(`[data-ops-job="${testJob.id}"]`)?.textContent ?? "", /vex.*TASK-12/);
    assert.ok(host.querySelector(`[data-ops-job="${job.id}"]`) === null, "the restart is shown once");
    assert.ok(host.querySelector('[data-ops-job="other"]'));
    // A tap outside the strip closes the drawer, like the changed-files dock.
    await act(async () => document.body.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true }) as unknown as Event));
    assert.equal(toggle.getAttribute("aria-expanded"), "false");

    // A finished job lingers with its outcome instead of vanishing.
    await act(async () => client.setQueryData(["ops-live-jobs"], {
      jobs: [{ ...job, state: "failed", terminal: true, finished_at: "2026-11-06T02:01:00Z" }],
    }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    assert.match(host.querySelector("[data-ops-jobs-strip]")?.textContent ?? "", /failed/);
    assert.match(host.textContent ?? "", /System frozen/);
  } finally {
    await act(async () => root.unmount());
    host.remove(); client.clear();
  }
  assert.equal(html.style.getPropertyValue(OPS_STRIP_OFFSET_VAR), "", "offset is cleared when the strip goes");
});

test("a job finishing keeps the same strip mounted: it publishes no height of its own (TASK-2831, TASK-3752)", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Fixture must never call the backend"); });
  const store = useNotificationStore.getState();
  store.clear(); store.resetSystemScope("fixture-user"); store.setSystemHistoryStatus("ready");
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const running = { ...testJob, id: "strip-2831" };
  client.setQueryData(["ops-live-jobs"], { jobs: [running] });
  client.setQueryData(["system-freeze"], { frozen: false, supported: true, maxTtlSeconds: 43200, canManage: false, freezes: [] });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const html = document.documentElement;
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}><MemoryRouter><SystemStatusBanners /></MemoryRouter></QueryClientProvider>,
    ));
    const strip = host.querySelector<HTMLElement>("[data-ops-jobs-strip]");
    assert.ok(strip);
    // TASK-3752: jobs alone fit the one row, so finishing moves nothing.
    assert.equal(html.style.getPropertyValue(OPS_STRIP_OFFSET_VAR), "");
    // The refetch that ends the job: no zero-delay outcome callback has run yet.
    await act(async () => client.setQueryData(["ops-live-jobs"], {
      jobs: [{ ...running, state: "succeeded", terminal: true, finished_at: "2026-11-06T02:01:00Z" }],
    }));
    assert.ok(host.querySelector("[data-ops-jobs-strip]") === strip, "same strip node, never unmounted");
    assert.match(strip.textContent ?? "", /succeeded/);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    assert.ok(host.querySelector("[data-ops-jobs-strip]") === strip);
    assert.equal(html.style.getPropertyValue(OPS_STRIP_OFFSET_VAR), "");
  } finally {
    await act(async () => root.unmount());
    host.remove(); client.clear();
  }
});

test("a freeze alone shows the strip with its row last; jobs arriving keep it mounted (TASK-2854)", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Fixture must never call the backend"); });
  const store = useNotificationStore.getState();
  store.clear(); store.resetSystemScope("fixture-user"); store.setSystemHistoryStatus("ready");
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  client.setQueryData(["ops-live-jobs"], { jobs: [] });
  client.setQueryData(["system-freeze"], {
    frozen: true, supported: true, maxTtlSeconds: 43200, canManage: false, signInAt: "here",
    freezes: [{
      gateId: 9, actor: "operator", reason: "fixture freeze", mine: false, admitUser: false,
      scope: { allAgents: true, bots: [], backends: [] },
      createdAt: "2026-11-06T02:00:00Z", expiresAt: "2099-11-06T02:00:00Z",
    }],
  });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}><MemoryRouter><SystemStatusBanners /></MemoryRouter></QueryClientProvider>,
    ));
    const strip = host.querySelector<HTMLElement>("[data-ops-jobs-strip]");
    assert.ok(strip, "the freeze shows without any job");
    assert.ok(strip.hasAttribute("data-frozen"));
    assert.ok(strip.querySelector("button[aria-expanded]:not([data-freeze-summary])") === null, "no jobs header");
    assert.equal(strip.lastElementChild?.hasAttribute("data-system-freeze-row"), true);
    assert.match(strip.textContent ?? "", /Sign in to lift/);
    assert.ok(host.querySelector(".fixed .rounded-full") === null, "the old floating pill is gone");

    await act(async () => client.setQueryData(["ops-live-jobs"], { jobs: [testJob] }));
    assert.ok(host.querySelector("[data-ops-jobs-strip]") === strip, "same strip node");
    const toggle = strip.querySelector<HTMLButtonElement>("button[aria-expanded]:not([data-freeze-summary])");
    assert.ok(toggle);
    await act(async () => toggle.click());
    assert.equal(strip.lastElementChild?.hasAttribute("data-system-freeze-row"), true, "row stays at the bottom when open");
    assert.match(toggle.className, /bg-\[#6b5306\]/, "the jobs header is yellow while every bot is frozen (TASK-4971)");

    await act(async () => client.setQueryData(["system-freeze"], { frozen: false, supported: true, maxTtlSeconds: 43200, canManage: false, freezes: [] }));
    assert.ok(host.querySelector("[data-system-freeze-row]") === null);
    assert.ok(host.querySelector("[data-ops-jobs-strip]") === strip);
    assert.doesNotMatch(toggle.className, /6b5306/, "a test run alone is not");
  } finally {
    await act(async () => root.unmount());
    host.remove(); client.clear();
  }
});

test("More room hides the job rows but keeps the restart and freeze rows (TASK-3412)", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Fixture must never call the backend"); });
  const { useMoreRoom } = await import("./opsStripVisibility");
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  client.setQueryData(["ops-live-jobs"], { jobs: [job, testJob] });
  client.setQueryData(["system-freeze"], {
    frozen: true, supported: true, maxTtlSeconds: 43200, canManage: false,
    freezes: [{
      gateId: 8, actor: "operator", reason: "fixture freeze", mine: false, admitUser: false,
      scope: { allAgents: true, bots: [], backends: [] },
      createdAt: "2026-11-06T02:00:00Z", expiresAt: "2099-11-06T02:00:00Z",
    }],
  });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const jobsHeader = () => host.querySelector("[data-ops-jobs-strip] button[aria-expanded]:not([data-freeze-summary])");
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}><MemoryRouter><SystemStatusBanners /></MemoryRouter></QueryClientProvider>,
    ));
    assert.ok(jobsHeader(), "jobs show by default");
    await act(async () => useMoreRoom.getState().setActive(true));
    assert.ok(jobsHeader() === null, "More room hides the job rows");
    assert.ok(document.documentElement.hasAttribute("data-ops-row-off"), "and gives their space back");
    assert.ok(host.querySelector(`[data-system-restart-row="${job.id}"]`), "the restart row stays");
    assert.match(host.textContent ?? "", /System frozen/);
    await act(async () => useMoreRoom.getState().setActive(false));
    assert.ok(jobsHeader(), "turning it off brings the jobs back");
    assert.ok(!document.documentElement.hasAttribute("data-ops-row-off"));
  } finally {
    useMoreRoom.getState().setActive(false);
    await act(async () => root.unmount());
    host.remove(); client.clear();
  }
});

test("idle: nothing shows and no row is taken; a job takes the row and gives it back (TASK-3752)", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Fixture must never call the backend"); });
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  client.setQueryData(["ops-live-jobs"], { jobs: [] });
  client.setQueryData(["system-freeze"], { frozen: false, supported: true, maxTtlSeconds: 43200, canManage: false, freezes: [] });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}><MemoryRouter><SystemStatusBanners /></MemoryRouter></QueryClientProvider>,
    ));
    const rowTaken = () => document.documentElement.hasAttribute("data-ops-row-shown");
    assert.equal(host.firstElementChild?.childElementCount, 0);
    assert.equal(rowTaken(), false);
    await act(async () => client.setQueryData(["ops-live-jobs"], { jobs: [testJob] }));
    assert.ok(host.querySelector("[data-ops-jobs-strip]"));
    assert.equal(rowTaken(), true);

    // The list was open when the jobs ran out: the next job starts folded.
    const toggle = () => host.querySelector<HTMLButtonElement>("[data-ops-jobs-strip] button[aria-expanded]");
    await act(async () => toggle()?.click());
    assert.equal(toggle()?.getAttribute("aria-expanded"), "true");
    await act(async () => client.setQueryData(["ops-live-jobs"], { jobs: [testJob, { ...testJob, id: "second" }] }));
    assert.equal(toggle()?.getAttribute("aria-expanded"), "true", "a live update leaves an open list open");
    await act(async () => client.setQueryData(["ops-live-jobs"], { jobs: [] }));
    assert.ok(host.querySelector("[data-ops-jobs-strip]") === null, "idle again");
    assert.equal(rowTaken(), false);
    await act(async () => client.setQueryData(["ops-live-jobs"], { jobs: [{ ...testJob, id: "next" }] }));
    assert.equal(toggle()?.getAttribute("aria-expanded"), "false");
  } finally {
    await act(async () => root.unmount());
    host.remove(); client.clear();
  }
});

test("folded: a summary that doesn't fit gives way before the first paint, with no clock tick (TASK-3752)", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Fixture must never call the backend"); });
  const { default: OpsJobsStrip } = await import("./OpsJobsStrip");
  const { opsStripRow } = await import("./opsStrip");
  // happy-dom has no layout: only the shortest summary "fits".
  const proto = window.HTMLElement.prototype;
  const original = Object.getOwnPropertyDescriptor(proto, "scrollWidth");
  Object.defineProperty(proto, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) { return (this.textContent ?? "").match(/Started|Waiting for a/) ? 900 : 0; },
  });
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const failed = opsStripRow({ ...testJob, state: "failed", terminal: true, finished_at: "2026-11-06T02:01:00Z", error_text: "exit 1" });
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}><MemoryRouter><OpsJobsStrip rows={[failed]} now={0} /></MemoryRouter></QueryClientProvider>,
    ));
    assert.equal(host.querySelector("[data-ops-overview]")?.getAttribute("data-ops-overview"), "1");
    assert.match(host.textContent ?? "", /failed.*exit 1.*1:00/);
    // The shortest wait still says when it is a call (TASK-4244).
    const running = opsStripRow({ ...testJob, id: "run", state: "running" });
    const queued = { ...testJob, id: "wait", state: "queued" };
    const held = opsStripRow({ ...queued, progress: { state: "waiting", reason: "live_call", detail: "waiting for a call to end" } });
    for (const [row, short] of [[held, /2 jobs.*Waiting for a call to end/], [opsStripRow(queued), /In queue/]] as const) {
      await act(async () => root.render(
        <QueryClientProvider client={client}><MemoryRouter><OpsJobsStrip rows={[running, row]} now={0} /></MemoryRouter></QueryClientProvider>,
      ));
      assert.match(host.textContent ?? "", short);
      assert.equal(host.querySelectorAll("[data-call-wait]").length, row === held ? 1 : 0);
    }
    // TASK-5102: on their own call, the chip and the label say it is them.
    try {
      await act(async () => useVoiceCallControls.setState({ controls: { inCall: true } as VoiceCallControls }));
      await act(async () => root.render(
        <QueryClientProvider client={client}><MemoryRouter><OpsJobsStrip rows={[held]} now={0} /></MemoryRouter></QueryClientProvider>,
      ));
      assert.equal(host.querySelector("[data-call-wait]")?.textContent, "Waiting for you to hang up");
      assert.match(host.querySelector("button")?.getAttribute("aria-label") ?? "", /Waiting for you to hang up$/);
    } finally {
      await act(async () => useVoiceCallControls.setState({ controls: null }));
    }
  } finally {
    if (original) Object.defineProperty(proto, "scrollWidth", original);
    else Reflect.deleteProperty(proto, "scrollWidth");
    await act(async () => root.unmount());
    host.remove(); client.clear();
  }
});
