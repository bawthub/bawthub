import assert from "node:assert/strict";
import test, { before } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ProviderUsage } from "../useUsage";

const window = new Window({ url: "http://localhost/tools/settings/quotas" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLInputElement: { configurable: true, value: window.HTMLInputElement },
  requestAnimationFrame: { configurable: true, value: (callback: FrameRequestCallback) => { callback(0); return 1; } },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
import { useAppStore } from "@/lib/useAppStore";
import { useQuotaWarningDismissals as store, quotaWarningCondition, restoreQuotaWarningDismissals } from "./quotaWarningDismissals";
import QuotaSummary, { QuotaProviderCard } from "../../(app)/(dashboard)/tools/_components/QuotaSummary";
import QuotasPage from "../../(app)/(dashboard)/tools/settings/quotas/page";
import { AccountDetails, AccountRow } from "../../(app)/(dashboard)/tools/settings/quotas/accounts";
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => { ({ createRoot } = await import("react-dom/client")); });

const report: ProviderUsage = {
  provider: "sample_api", display_name: "Sample API", backend: null, kind: "balance",
  available: true, status: "ok", error: null, fetched_at: 1_792_000_200,
  cached: false, limits: [], balance_supported: true, manual_balance_supported: true,
  balance: { amount_usd: 135, remaining_usd: 22.99, used_usd: 112.01,
    as_of: 1_792_000_000, source: "bawt_recorded_estimate", updated_at: 1_792_000_100, unpriced_turns: 2 },
};
const withCount = (count: number) => ({ ...report, balance: { ...report.balance!, unpriced_turns: count } });
const reset = () => { store.setState({ dismissed: [] }); useAppStore.setState({ selectedUser: "sample-user" }); };
const dismiss = (host: HTMLElement) => [...host.querySelectorAll("button")].find((b) => b.textContent === "Dismiss notice");
const costDetails = (host: HTMLElement) => [...host.querySelectorAll("details")].filter((d) => d.firstElementChild?.textContent === "Balance details");
async function flush() { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); }); }

// Deliberately the same count+anchor: the source contract cannot distinguish a
// same-count replacement of unknown-cost turns; no ledger-time heuristic lies.
test("condition uses anchor+count, ignoring ordinary balance/ledger/route changes", () => {
  assert.equal(quotaWarningCondition(report), quotaWarningCondition({ ...report, access_path_key: "other-route",
    balance: { ...report.balance!, remaining_usd: 20, used_usd: 115, updated_at: 1_792_000_300 } }));
  assert.notEqual(quotaWarningCondition(report), quotaWarningCondition(withCount(3)));
  assert.notEqual(quotaWarningCondition(report), quotaWarningCondition({ ...report, balance: { ...report.balance!, as_of: 1_792_100_000 } }));
  for (const balance of [null, { ...report.balance!, as_of: null }, { ...report.balance!, unpriced_turns: 0 },
    { ...report.balance!, source: "provider_reported" as const }, { ...report.balance!, unpriced_turns: Number.NaN }]) {
    assert.equal(quotaWarningCondition({ ...report, balance }), null);
  }
});

test("persisted presentation acknowledgment is user/provider scoped, bounded, and validates restore", async () => {
  reset();
  store.getState().acknowledge(report, "sample-user");
  const saved = JSON.parse(window.localStorage.getItem("quota-warning-dismissals-v1")!);
  assert.deepEqual(saved.state.dismissed, store.getState().dismissed);
  store.setState({ dismissed: [] });
  window.localStorage.setItem("quota-warning-dismissals-v1", JSON.stringify(saved));
  await store.persist.rehydrate();
  assert.equal(store.getState().dismissed.length, 1);
  store.getState().acknowledge({ ...report, provider: "other-provider" }, "sample-user");
  store.getState().acknowledge(report, "other-user");
  store.getState().observe(withCount(3), "sample-user");
  assert.deepEqual(store.getState().dismissed.map((e) => [e.user, e.provider]), [["sample-user", "other-provider"], ["other-user", "sample_api"]]);
  assert.deepEqual(restoreQuotaWarningDismissals([null, {}, { user: "", provider: "x", condition: "x" }]), []);
  assert.equal(restoreQuotaWarningDismissals(Array.from({ length: 250 }, () => ({ user: "u", provider: "p", condition: "c" }))).length, 200);
});

test("only explicit fresh counts rearm; errors/cached/absent data never claim recovery", () => {
  reset(); store.getState().acknowledge(report, "sample-user");
  for (const candidate of [{ ...withCount(0), status: "error" }, { ...withCount(0), cached: true },
    { ...withCount(0), available: false }, { ...report, balance: null },
    { ...report, balance: { ...report.balance!, unpriced_turns: undefined } }]) {
    store.getState().observe(candidate, "sample-user");
    assert.equal(store.getState().dismissed.length, 1);
  }
  store.getState().observe(withCount(0), "sample-user");
  assert.equal(store.getState().dismissed.length, 0);
  store.getState().acknowledge(report, "sample-user");
  store.getState().observe(withCount(3), "sample-user");
  assert.equal(store.getState().dismissed.length, 0, "2→3→2 must not revive an old acknowledgment");
});

test("mounted Home and settings share dismissal; compact estimate, details, remount and new warnings", async () => {
  reset();
  const host = document.createElement("div"); document.body.append(host);
  let root = createRoot(host);
  const render = async (value = report) => act(async () => root.render(<>
    <div data-home><QuotaProviderCard provider={value} limits={[]} /></div>
    <div data-settings><div data-row><AccountRow account={{ provider: value }} onOpen={() => {}} /></div>
      <AccountDetails account={{ provider: value }} onBalanceSaved={() => {}} onVisibility={() => {}} updating={false} /></div>
  </>));
  try {
    await render(); await flush();
    assert.equal(costDetails(host).length, 2);
    assert.ok(costDetails(host).every((d) => d.open));
    assert.equal(host.querySelector("[data-row]")?.textContent?.includes("2 turns uncounted"), true);
    const button = dismiss(host)!; assert.ok(button);
    button.focus(); await act(async () => button.click());
    assert.ok(costDetails(host).every((d) => !d.open), "dismiss collapses both presentations");
    assert.equal(document.activeElement?.textContent, "Balance details", "focus returns to an available disclosure");
    assert.ok(dismiss(host) === undefined);
    assert.match(host.querySelector("[data-home]")?.textContent ?? "", /≈ \$22\.99/);
    assert.doesNotMatch(host.querySelector("[data-row]")?.textContent ?? "", /uncounted/);
    const details = costDetails(host)[0];
    await act(async () => { details.open = true; });
    assert.match(details.textContent ?? "", /2 turns uncounted/);
    assert.match(details.textContent ?? "", /Refreshing quotas cannot reconstruct missing final costs/);
    assert.match(details.textContent ?? "", /App-recorded estimate/);
    assert.ok(details.querySelector("time"));
    await act(async () => root.unmount());
    const persisted = window.localStorage.getItem("quota-warning-dismissals-v1")!;
    store.setState({ dismissed: [] }); window.localStorage.setItem("quota-warning-dismissals-v1", persisted);
    await act(async () => store.persist.rehydrate()); root = createRoot(host);
    await render({ ...report, balance: { ...report.balance!, remaining_usd: 21.99, updated_at: 1_792_000_900 } });
    assert.ok(costDetails(host).every((d) => !d.open), "ordinary movement/remount retains acknowledgement");
    await render(withCount(3));
    assert.ok(costDetails(host).every((d) => d.open)); assert.ok(dismiss(host));
    assert.match(host.textContent ?? "", /3 turns uncounted/);
    await act(async () => dismiss(host)!.click());
    await render({ ...withCount(3), balance: { ...withCount(3).balance, as_of: 1_792_100_000 } });
    assert.ok(costDetails(host).every((d) => d.open), "new baseline reopens");
    await act(async () => dismiss(host)!.click());
    await act(async () => useAppStore.setState({ selectedUser: "other-user" }));
    assert.ok(costDetails(host).every((d) => d.open), "a different user has not acknowledged this notice");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test("settings balance deep-link opens the balance form and keeps editing safeguards", async (t) => {
  reset(); store.getState().acknowledge(report, "sample-user");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  client.setQueryData(["runtime-settings", "global"], { settings: [{ key: "inactive_usage_providers", value: [] }] });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(init?.method ?? "GET", "GET");
    return String(input).startsWith("/api/chat/proxy/v1/usage")
      ? Response.json({ fetched_at: report.fetched_at, providers: [report] })
      : Response.json({ providers: [] });
  });
  window.location.hash = "balance-sample_api";
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><QuotasPage /></QueryClientProvider>));
    await flush(); await flush();
    const form = document.querySelector("#balance-sample_api")!;
    assert.ok(form);
    assert.equal(form.querySelector("input")?.getAttribute("placeholder"), "USD");
    assert.match(form.textContent ?? "", /Enter the credit your provider console shows, not the estimate/);
    assert.ok(document.activeElement ===form.querySelector("input"));
    assert.equal(store.getState().dismissed.length, 1, "inspecting/editing does not revoke acknowledgment");
  } finally {
    await act(async () => root.unmount()); client.clear(); host.remove(); window.location.hash = "";
  }
});

test("mounted Home fetch and settings route retain GET-only behavior across acknowledgment and refresh errors", async (t) => {
  reset();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  client.setQueryData(["runtime-settings", "global"], { settings: [{ key: "inactive_usage_providers", value: [] }] });
  let fail = false; const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(init?.method ?? "GET", "GET", "acknowledgment must never write API/accounting state");
    const url = String(input); calls.push(url);
    if (url.startsWith("/api/chat/proxy/v1/usage")) return fail
      ? Response.json({ error: "offline" }, { status: 503 })
      : Response.json({ fetched_at: report.fetched_at, providers: [report] });
    if (url === "/api/chat/proxy/v1/providers" || url === "/api/chat/proxy/v1/providers/health") return Response.json({ providers: [] });
    throw new Error(`Unexpected fixture request: ${url}`);
  });
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><QuotaSummary /><QuotasPage /></MemoryRouter></QueryClientProvider>));
    await flush(); await flush(); assert.ok(dismiss(host));
    const before = calls.length; await act(async () => dismiss(host)!.click());
    assert.equal(calls.length, before, "dismiss is browser-local only");
    assert.ok(costDetails(host).every((d) => !d.open));
    fail = true;
    const refresh = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Refresh")!;
    await act(async () => refresh.click());
    assert.match(host.querySelector("[role=alert]")?.textContent ?? "", /503/);
    assert.ok(costDetails(host).every((d) => !d.open));
    assert.match(host.textContent ?? "", /≈ \$22\.99/);
  } finally { await act(async () => root.unmount()); client.clear(); host.remove(); }
});

test("a stale tab observing an unchanged report never wipes another tab's dismissal (TASK-3266)", async () => {
  reset();
  store.getState().acknowledge(report, "sample-user"); // tab A
  const saved = window.localStorage.getItem("quota-warning-dismissals-v1")!;
  store.setState({ dismissed: [] }); // tab B: loaded before A dismissed
  window.localStorage.setItem("quota-warning-dismissals-v1", saved);
  store.getState().observe(report, "sample-user");
  store.getState().observe({ ...report, provider: "other-provider" }, "sample-user");
  assert.equal(window.localStorage.getItem("quota-warning-dismissals-v1"), saved);
  await store.persist.rehydrate();
  assert.equal(store.getState().dismissed.length, 1);
  // A real change still ends the dismissal, from the latest stored list.
  store.getState().observe(withCount(3), "sample-user");
  assert.deepEqual(JSON.parse(window.localStorage.getItem("quota-warning-dismissals-v1")!).state.dismissed, []);
});
