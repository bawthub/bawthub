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

const newBalance = { ...report, balance: { ...report.balance!, as_of: 1_792_100_000 } };

test("the notice is about the balance that was set, not the count, amounts or route", () => {
  assert.equal(quotaWarningCondition(report), quotaWarningCondition({ ...report, access_path_key: "other-route",
    balance: { ...report.balance!, remaining_usd: 20, used_usd: 115, updated_at: 1_792_000_300 } }));
  assert.equal(quotaWarningCondition(report), quotaWarningCondition(withCount(3)));
  assert.notEqual(quotaWarningCondition(report), quotaWarningCondition(newBalance));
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
  store.getState().observe(newBalance, "sample-user");
  assert.deepEqual(store.getState().dismissed.map((e) => [e.user, e.provider]), [["sample-user", "other-provider"], ["other-user", "sample_api"]]);
  assert.deepEqual(restoreQuotaWarningDismissals([null, {}, { user: "", provider: "x", condition: "x" }]), []);
  assert.equal(restoreQuotaWarningDismissals(Array.from({ length: 250 }, () => ({ user: "u", provider: "p", condition: "c" }))).length, 200);
});

test("only a new balance ends a dismissal; counts, errors, cached and absent data never do", () => {
  reset(); store.getState().acknowledge(report, "sample-user");
  for (const candidate of [withCount(3), withCount(0), withCount(369), { ...newBalance, status: "error" },
    { ...newBalance, cached: true }, { ...newBalance, available: false }, { ...report, balance: null },
    { ...report, balance: { ...report.balance!, unpriced_turns: undefined } }]) {
    store.getState().observe(candidate, "sample-user");
    assert.equal(store.getState().dismissed.length, 1);
  }
  store.getState().observe(newBalance, "sample-user");
  assert.equal(store.getState().dismissed.length, 0);
});

test("mounted Home and settings share dismissal; compact estimate, details, remount and a new balance", async () => {
  reset();
  const host = document.createElement("div"); document.body.append(host);
  let root = createRoot(host);
  const client = new QueryClient();
  for (const user of ["sample-user", "other-user"]) client.setQueryData(["admin-access", user], { isAdmin: true });
  const render = async (value = report) => act(async () => root.render(<QueryClientProvider client={client}>
    <div data-home><QuotaProviderCard provider={value} limits={[]} /></div>
    <div data-settings><div data-row><AccountRow account={{ provider: value }} onOpen={() => {}} /></div>
      <AccountDetails account={{ provider: value }} onBalanceSaved={() => {}} onVisibility={() => {}} updating={false} /></div>
  </QueryClientProvider>));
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
    assert.match(details.textContent ?? "", /a model has no known price or a turn's token counts never arrived/);
    assert.match(details.textContent ?? "", /App-recorded estimate/);
    assert.ok(details.querySelector("time"));
    await act(async () => root.unmount());
    const persisted = window.localStorage.getItem("quota-warning-dismissals-v1")!;
    store.setState({ dismissed: [] }); window.localStorage.setItem("quota-warning-dismissals-v1", persisted);
    await act(async () => store.persist.rehydrate()); root = createRoot(host);
    await render({ ...report, balance: { ...report.balance!, remaining_usd: 21.99, updated_at: 1_792_000_900 } });
    assert.ok(costDetails(host).every((d) => !d.open), "ordinary movement/remount retains acknowledgement");
    await render(withCount(3));
    assert.ok(costDetails(host).every((d) => !d.open), "another uncounted turn doesn't bring it back");
    assert.ok(dismiss(host) === undefined);
    await render(newBalance);
    assert.ok(costDetails(host).every((d) => d.open), "new baseline reopens");
    await act(async () => dismiss(host)!.click());
    await act(async () => useAppStore.setState({ selectedUser: "other-user" }));
    assert.ok(costDetails(host).every((d) => d.open), "a different user has not acknowledged this notice");
  } finally { await act(async () => root.unmount()); client.clear(); host.remove(); }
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
  store.getState().observe(newBalance, "sample-user");
  assert.deepEqual(JSON.parse(window.localStorage.getItem("quota-warning-dismissals-v1")!).state.dismissed, []);
});
