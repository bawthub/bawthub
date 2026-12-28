import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { useAppStore } from "@/lib/useAppStore";
import QuotasPage from "./page";

const window = new Window({ url: "http://localhost/tools/settings/quotas" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLInputElement: { configurable: true, value: window.HTMLInputElement },
  requestAnimationFrame: { configurable: true, value: (callback: FrameRequestCallback) => { callback(0); return 1; } },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

// Intentionally old ledger time with a fresh report: refreshing must not turn
// unknown costs into zeros or pretend the ledger was updated by this GET.
const ledgerTime = 1_792_000_100;
const report = {
  provider: "sample_api", display_name: "Sample API", kind: "balance",
  available: true, status: "ok", error: null, fetched_at: 1_792_000_200,
  cached: false, limits: [], balance_supported: true, manual_balance_supported: true,
  balance: { amount_usd: 135, remaining_usd: 25.43, used_usd: 109.57,
    as_of: 1_792_000_000, source: "bawt_recorded_estimate", updated_at: ledgerTime, unpriced_turns: 2 },
};

async function flush() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}

function button(host: HTMLElement, text: string) {
  const found = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
  assert.ok(found, `Missing ${text} button`);
  return found;
}

test("a failed quota refresh remains visible alongside the last balance and retry recovers", async (t) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  client.setQueryData(["runtime-settings", "global"], { settings: [{ key: "inactive_usage_providers", value: [] }] });
  let usageRequests = 0;
  const calls: Array<{ url: string; method: string }> = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET" });
    assert.equal(init?.method ?? "GET", "GET", "The fixture must not perform any writes");
    if (url.startsWith("/api/chat/proxy/v1/usage/tool-waste")) {
      return Response.json({ days: 7, bots: [], ranked: [], low_sample: [] });
    }
    if (url.startsWith("/api/chat/proxy/v1/usage/utility")) {
      return Response.json({ days: 1, rows: [] });
    }
    if (url.startsWith("/api/chat/proxy/v1/usage")) {
      usageRequests++;
      if (usageRequests === 2) return Response.json({ error: "offline" }, { status: 503 });
      return Response.json({ fetched_at: report.fetched_at, providers: [report] });
    }
    if (url.startsWith("/api/chat/bots")) return Response.json({ data: [] });
    if (url === "/api/chat/proxy/v1/providers" || url === "/api/chat/proxy/v1/providers/health") {
      return Response.json({ providers: [] });
    }
    throw new Error(`Unexpected fixture request: ${url}`);
  });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><QuotasPage /></QueryClientProvider>));
    await flush();
    assert.match(host.textContent ?? "", /\$25\.43/);
    assert.ok(host.querySelector('[role="alert"]') === null);
    await act(async () => button(host, "Refresh").click());
    assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Usage request failed \(503\)/);
    assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Showing the last loaded values/);
    assert.match(host.textContent ?? "", /≈ \$25\.43/);
    assert.doesNotMatch(host.textContent ?? "", /uncounted/);
    assert.equal(calls.filter((call) => call.url.endsWith("?force=true")).length, 1);
    await act(async () => button(host, "Try again").click());
    assert.ok(host.querySelector('[role="alert"]') === null);
    assert.match(host.textContent ?? "", /≈ \$25\.43/);
    assert.equal(usageRequests, 3);
    const row = [...host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label")?.startsWith("Sample API"));
    assert.ok(row);
    await act(async () => row.click());
    await act(async () => button(host, "Account details").click());
    const dialog = document.querySelector('[role="dialog"]');
    assert.match(dialog?.textContent ?? "", /Balance entered/);
    const explained = [...dialog!.querySelectorAll("details")].find((d) => /2 turns uncounted/.test(d.textContent ?? ""));
    assert.equal(explained?.open, false, "the explanation waits inside closed Balance details");
    assert.equal(dialog?.querySelector("time")?.getAttribute("datetime"), new Date(ledgerTime * 1000).toISOString());
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  }
});

test("the chat's balance link opens the balance form", async (t) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  client.setQueryData(["runtime-settings", "global"], { settings: [{ key: "inactive_usage_providers", value: [] }] });
  client.setQueryData(["admin-access", useAppStore.getState().selectedUser], { isAdmin: true });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(init?.method ?? "GET", "GET");
    const url = String(input);
    if (url === "/api/admin-access") return Response.json({ isAdmin: true });
    return url.startsWith("/api/chat/proxy/v1/usage")
      ? Response.json({ fetched_at: report.fetched_at, providers: [report] })
      : Response.json({ providers: [] });
  });
  window.location.hash = "balance-sample_api";
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><QuotasPage /></QueryClientProvider>));
    await flush();
    await flush();
    const form = document.querySelector('[role="dialog"] form');
    assert.ok(form);
    assert.match(form.textContent ?? "", /Enter the credit your provider console shows, not the estimate/);
    assert.ok(document.activeElement === form.querySelector("input"));
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    window.location.hash = "";
  }
});
