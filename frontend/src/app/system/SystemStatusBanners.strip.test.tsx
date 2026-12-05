import assert from "node:assert/strict";
import { after, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { useNotificationStore } from "../notifications/useNotificationStore";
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
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
notifyManager.setScheduler(callback => callback());
after(() => window.happyDOM.abort());

const job: OpsJob = {
  id: "strip-2702", operation: "llm-bawt.restart-app", state: "running", args: { task_id: "TASK-12" },
  terminal: false, submitted_at: "2026-11-06T02:00:00Z", finished_at: null,
  exit_code: null, error_text: null, caller: { bot_id: "vex" },
};

test("mounted strip: docks with the freeze banner, expands to every job, publishes its offset, and has no dismiss", async t => {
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
    assert.match(strip.textContent ?? "", /app restart · llm-bawt · restarting · TASK-12 · vex/);
    assert.match(host.textContent ?? "", /System frozen/);
    assert.ok(host.querySelector('button[aria-label^="Dismiss "]') === null);
    assert.notEqual(html.style.getPropertyValue(OPS_STRIP_OFFSET_VAR), "");

    const toggle = strip.querySelector<HTMLButtonElement>("button[aria-expanded]");
    assert.ok(toggle);
    await act(async () => client.setQueryData(["ops-live-jobs"], {
      jobs: [job, { ...job, id: "other", operation: "bawthub.restart-frontend", args: {} }],
    }));
    assert.match(strip.textContent ?? "", /2 running/);
    await act(async () => toggle.click());
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    assert.match(host.querySelector(`[data-ops-job="${job.id}"]`)?.textContent ?? "", /restarting.*by vex.*TASK-12/);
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
