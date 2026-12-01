import assert from "node:assert/strict";
import { after, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import OpsJobHistorySection from "../notifications/OpsJobHistorySection";
import { opsBellEntries } from "../notifications/opsBellEntries";
import { useNotificationStore } from "../notifications/useNotificationStore";
import SystemStatusBanners from "./SystemStatusBanners";

const window = new Window({ url: "http://localhost/tools" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  MutationObserver: { configurable: true, value: window.MutationObserver },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
notifyManager.setScheduler(callback => callback());
after(() => window.happyDOM.abort());

const job: OpsJob = {
  id: "dismiss-2087", operation: "llm-bawt.restart-app", state: "running", args: {},
  terminal: false, submitted_at: "2026-11-06T02:00:00Z", finished_at: null,
  exit_code: null, error_text: null, caller: { bot_id: "vex" },
};

function BellSection() {
  const history = useNotificationStore(s => s.history);
  const observed = useNotificationStore(s => s.observedOpsJobs);
  return <OpsJobHistorySection entries={opsBellEntries(history, observed)} onNavigate={() => {}} />;
}

for (const status of ["ready", "unsupported"] as const) {
  test(`mounted ${status}: dismiss removes banner without a pill; bell updates and freeze/other job remain`, async t => {
    t.mock.method(globalThis, "fetch", async () => { throw new Error("Fixture must never call the backend"); });
    const store = useNotificationStore.getState();
    store.clear(); store.resetSystemScope("fixture-user"); store.setSystemHistoryStatus(status);
    window.sessionStorage.clear();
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
    try {
      await act(async () => root.render(
        <QueryClientProvider client={client}><MemoryRouter>
          <SystemStatusBanners /><BellSection />
        </MemoryRouter></QueryClientProvider>,
      ));
      const close = host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss app restart status banner"]');
      assert.ok(close);
      await act(async () => close.click());
      assert.ok(host.querySelector('button[aria-label^="Dismiss "]') === null);
      assert.doesNotMatch(host.textContent ?? "", /\d+ hidden|Show .*status banner/i);
      assert.match(host.textContent ?? "", /System frozen/);
      assert.match(host.querySelector(`[data-ops-job="${job.id}"]`)?.textContent ?? "", /restarting/);
      // Another active banner remains independent of the dismissed job.
      await act(async () => client.setQueryData(["ops-live-jobs"], {
        jobs: [job, { ...job, id: "other", operation: "bawthub.restart-frontend" }],
      }));
      assert.ok(host.querySelector('button[aria-label="Dismiss frontend restart status banner"]'));
      await act(async () => client.setQueryData(["ops-live-jobs"], {
        jobs: [{ ...job, state: "failed", terminal: true }],
      }));
      assert.match(host.querySelector(`[data-ops-job="${job.id}"]`)?.textContent ?? "", /failed/);
      assert.ok(host.querySelector('button[aria-label="Dismiss app restart status banner"]') === null);
      assert.match(host.textContent ?? "", /System frozen/);
      assert.doesNotMatch(host.textContent ?? "", /\d+ hidden/i);
      assert.equal(useNotificationStore.getState().notifications.length, 0);
    } finally {
      await act(async () => root.unmount());
      host.remove(); client.clear();
    }
  });
}
