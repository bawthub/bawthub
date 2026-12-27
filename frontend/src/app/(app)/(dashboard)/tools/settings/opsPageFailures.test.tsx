/** TASK-4303: what the Ops pages keep and say when a read or an action fails. */
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import React, { act, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import AutomationSettingsPage from "./automation/page";
import QuotasPage from "./quotas/page";
import HealthSection from "./system/health/HealthSection";
import SystemOverview from "./system/health/SystemOverview";

const window = new Window({ url: "http://localhost/ops" });
for (const [key, value] of Object.entries({
  window, document: window.document, navigator: window.navigator, localStorage: window.localStorage,
  HTMLElement: window.HTMLElement, HTMLInputElement: window.HTMLInputElement, Element: window.Element, Node: window.Node,
  getComputedStyle: window.getComputedStyle.bind(window),
  requestAnimationFrame: (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
  IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { configurable: true, value });
// A reconnect's random delay (onAppResync spread) is its own test's business.
Math.random = () => 0;

type Reply = (url: string, method: string) => Response | null;
let reply: Reply = () => null;
let requests: string[] = [];
const refused = () => Response.json({ error: "Sample refusal" }, { status: 403 });
const settle = (ms = 30) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
let unmount: () => Promise<void> = async () => {};

beforeEach((t) => {
  requests = [];
  useNotificationStore.setState({ notifications: [] });
  (t as { mock: { method: typeof test.mock.method } }).mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), method = init?.method ?? "GET";
    requests.push(`${method} ${url}`);
    return reply(url, method) ?? Response.json({});
  });
});
afterEach(async () => { await unmount(); });

async function mount(node: ReactNode) {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>));
  await settle();
  unmount = async () => { await act(async () => root.unmount()); client.clear(); host.remove(); unmount = async () => {}; };
  return host;
}
const button = (name: string) => {
  const found = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name);
  assert.ok(found, `Missing ${name} button`);
  return found;
};
const click = async (name: string) => { await act(async () => button(name).click()); await settle(); };
const emit = async (name: string, detail: object) => {
  await act(async () => { window.dispatchEvent(new window.CustomEvent(name, { detail })); });
  await settle(320);
};
const toasts = () => useNotificationStore.getState().notifications.map((n) => `${n.tone}: ${n.title ?? ""} ${n.message ?? ""}`);

const job = {
  id: "sample-job", job_type: "media_gc", bot_id: "*", enabled: true, interval_minutes: 5, last_status: "success",
  last_run_at: null, next_run_at: null, last_duration_ms: null, last_error: null,
};

test("a refused trigger is announced wherever the page is scrolled", async () => {
  reply = (url, method) => method === "POST" ? refused() : /\/v1\/jobs$/.test(url) ? Response.json({ jobs: [job], total_count: 1 }) : null;
  await mount(<AutomationSettingsPage />);
  await click("Trigger now");
  assert.equal(toasts().length, 1);
  assert.match(toasts()[0], /^error: .*Couldn't trigger Media Gc: Sample refusal/);
});

test("a failed background refresh keeps the jobs and an open editor", async () => {
  let down = false;
  reply = (url) => /\/v1\/jobs$/.test(url) ? down ? refused() : Response.json({ jobs: [job], total_count: 1 }) : null;
  const host = await mount(<AutomationSettingsPage />);
  await click("Edit job settings");
  assert.ok(document.querySelector('[role="dialog"]'));
  down = true;
  await emit("app:state-changed", { topics: ["maintenance_jobs"] });
  assert.match(host.textContent ?? "", /Jobs couldn't be refreshed/);
  assert.match(host.textContent ?? "", /Media Gc/);
  assert.ok(document.querySelector('[role="dialog"]'), "the editor stays open");
  down = false;
  await click("Retry loading jobs");
  assert.doesNotMatch(host.textContent ?? "", /couldn't be refreshed/);
});

test("a first load that fails says so and shows no empty list", async () => {
  reply = (url) => /\/v1\/jobs$/.test(url) ? refused() : null;
  const host = await mount(<AutomationSettingsPage />);
  assert.match(host.textContent ?? "", /Jobs couldn't be loaded/);
  assert.doesNotMatch(host.textContent ?? "", /No jobs scheduled/);
});

const account = (used_pct: number, fetched_at: number) => ({
  provider: "claude", display_name: "Claude", backend: null, kind: "subscription_windows", available: true, status: "ok",
  error: null, fetched_at, cached: false, balance_supported: false,
  limits: [{ id: "five_hour", label: "5-hour limit", used_pct, resets_at: null, window: "5h", severity: "normal", active: true }],
});
const usageReply = (state: { used: number; breakdown: boolean }): Reply => (url) => {
  if (/usage\/(tool-waste|utility)/.test(url)) return state.breakdown ? Response.json({ rows: [], bots: [], ranked: [], low_sample: [] }) : refused();
  if (/\/v1\/usage(\?|$)/.test(url)) return Response.json({ fetched_at: 100, providers: [account(state.used, 100)] });
  if (/\/v1\/providers/.test(url)) return Response.json({ providers: [] });
  if (url.startsWith("/api/chat/bots")) return Response.json({ data: [] });
  return null;
};

test("Usage: Refresh reloads the breakdown panels too", async () => {
  const state = { used: 10, breakdown: false };
  reply = usageReply(state);
  const host = await mount(<QuotasPage />);
  assert.match(host.textContent ?? "", /Tool waste request failed/);
  state.breakdown = true;
  await click("Refresh");
  assert.doesNotMatch(host.textContent ?? "", /request failed/);
  assert.match(host.textContent ?? "", /No tool calls in this range/);
});

test("Usage: pushed limits and a reconnect update the accounts", async () => {
  const state = { used: 10, breakdown: true };
  reply = usageReply(state);
  const host = await mount(<QuotasPage />);
  assert.match(host.textContent ?? "", /10%/);
  await emit("app:provider-usage", { access_path_key: "anthropic-oauth", report: account(35, 200) });
  assert.match(host.textContent ?? "", /35%/);
  await emit("app:provider-usage", { access_path_key: "anthropic-oauth", report: account(12, 150) });
  assert.match(host.textContent ?? "", /35%/, "an older report never replaces a newer one");
  state.used = 61;
  await emit("app:resync", { reason: "wake", gapMs: 0 });
  assert.match(host.textContent ?? "", /61%/);
});

test("Usage: a slow read never undoes limits pushed while it ran, on the first load or later", async () => {
  const state = { used: 10, breakdown: true };
  let release: () => void = () => {};
  const usual = usageReply(state);
  const held = () => new Promise<void>((resolve) => { release = resolve; });
  let gate = held();
  reply = usual;
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await real(input, init);
    if (/\/v1\/usage(\?|$)/.test(String(input))) await gate;
    return response;
  }) as typeof fetch;
  const host = await mount(<QuotasPage />);
  await emit("app:provider-usage", { access_path_key: "anthropic-oauth", report: account(35, 200) });
  release(); await settle();
  assert.match(host.textContent ?? "", /35%/);
  gate = held();
  await click("Refresh");
  await emit("app:provider-usage", { access_path_key: "anthropic-oauth", report: account(48, 300) });
  release(); await settle();
  assert.match(host.textContent ?? "", /48%/);
});

test("System: a failed load never claims nothing is monitored", async () => {
  const host = await mount(<SystemOverview payload={undefined} loading={false} error={new Error("Sample failure")} checking={false} onRetry={() => {}} retrying={false}
    onCheckNow={() => {}} onConfigure={() => {}} servicesPage maintenance={null} />);
  assert.match(host.textContent ?? "", /Sample failure/);
  assert.doesNotMatch(host.textContent ?? "", /are monitored|is watched yet/);
});

test("System: a refused Check now and a failed monitor list are both reported", async () => {
  const health = { status: "ok", checkedAt: new Date().toISOString(), summary: { ok: 0, degraded: 0, down: 0 }, checks: [] };
  const check = { id: "one", name: "Sample monitor", group: "Home", kind: "http", target: "http://sample.test", enabled: true, critical: false, config: {} };
  let listDown = true;
  reply = (url, method) => {
    if (method !== "GET" || url.endsWith("fresh=1")) return refused();
    if (url.endsWith("/health/checks")) return listDown ? refused() : Response.json({ checks: [check] });
    return url.endsWith("/api/system/health") ? Response.json(health) : null;
  };
  await mount(<HealthSection maintenance={null} />);
  await click("Check now");
  assert.match(toasts().join("\n"), /error: .*Couldn't run the checks: Sample refusal/);
  await click("Edit monitors →");
  listDown = false;
  await click("Retry loading monitors");
  assert.match(document.body.textContent ?? "", /Sample monitor/);
  await click("Monitored");
  const alerts = () => [...document.querySelectorAll('[role="alert"]')].map((node) => node.textContent).join("\n");
  assert.match(alerts(), /Couldn't change this monitor: Sample refusal/, "said in the sheet, which covers notifications");
  await click("Restore defaults");
  assert.match(alerts(), /Couldn't restore defaults: Sample refusal/);
});
