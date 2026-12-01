import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProviderCard, USAGE_TO_ADAPTER } from "./page";
import { balanceRequest } from "@/app/providers/ProviderBalanceControl";
import type { ProviderDescriptor } from "@/app/providers/useProviders";
import type { ProviderUsage } from "@/app/chat/useUsage";

const report: ProviderUsage = {
  provider: "sample", display_name: "Sample API", backend: null, kind: "balance",
  access_path_key: "sample-api", available: true, status: "ok", error: null,
  fetched_at: 110, cached: false, limits: [], balance_supported: true, manual_balance_supported: true,
  balance: { amount_usd: 50, remaining_usd: 43.75, used_usd: 6.25,
    as_of: 100, source: "bawt_recorded_estimate" },
};
const descriptor: ProviderDescriptor = {
  id: "sample", label: "Sample API", auth_methods: ["api_key"],
  connection: { provider: "sample", status: "connected", auth_method: "api_key",
    account: null, meta: {}, connected: true, connected_at: null, updated_at: null },
};

function render(connected: boolean, usage: ProviderUsage = report) {
  return renderToStaticMarkup(createElement(ProviderCard, {
    provider: usage, descriptor: {
      ...descriptor, connection: { ...descriptor.connection, connected },
    },
    onBalanceSaved: () => {}, onDeactivate: () => {}, deactivating: false,
  }));
}

test("connected API accounts default expanded with current credit and set-balance input", () => {
  const html = render(true);
  assert.match(html, /<details open=""/);
  assert.match(html, /\$43\.75 left/);
  assert.match(html, /API credit left/);
  assert.match(html, /id="balance-sample"/);
  assert.match(html, /<input[^>]*type="number"[^>]*>/);
  assert.match(html, /Set balance as of now/);
});

test("provider-reported credit shows supplied total and account usage", () => {
  const html = render(true, { ...report, manual_balance_supported: false,
    balance: { amount_usd: 80, remaining_usd: 73.5, used_usd: 6.5,
      as_of: null, source: "provider_reported" } });
  assert.match(html, /\$80\.00 total credit/);
  assert.match(html, /\$6\.50 used/);
  assert.doesNotMatch(html, /Original deposit and account-wide charges are unknown/);
});

test("provider-reported remaining credit without a total keeps unknown-total copy", () => {
  const html = render(true, { ...report, manual_balance_supported: false,
    balance: { amount_usd: null, remaining_usd: 43.75, used_usd: null,
      as_of: null, source: "provider_reported" } });
  assert.match(html, /Original deposit and account-wide charges are unknown/);
});

test("connected API-key accounts keep the input visible against an older usage service", () => {
  const html = renderToStaticMarkup(createElement(ProviderCard, {
    provider: { ...report, kind: "subscription_windows", balance_supported: undefined, balance: undefined },
    descriptor, onBalanceSaved: () => {}, onDeactivate: () => {}, deactivating: false,
  }));
  assert.match(html, /<details open=""/);
  assert.match(html, /<input[^>]*type="number"[^>]*disabled=""[^>]*>/);
  assert.match(html, /update is needed before a balance can be saved/);
});

test("disconnected account defaults closed and does not offer balance writes", () => {
  const html = render(false);
  assert.doesNotMatch(html, /<details open=""/);
  assert.doesNotMatch(html, /<input[^>]*type="number"[^>]*>/);
});

test("disconnected OpenAI API account stays closed even when usage reports available", () => {
  const usage = { ...report, provider: "openai_api", display_name: "OpenAI API" };
  const providerDescriptors: Record<string, ProviderDescriptor> = {
    "openai-api": { ...descriptor, id: "openai-api", connection: { ...descriptor.connection, connected: false } },
  };
  const html = renderToStaticMarkup(createElement(ProviderCard, {
    provider: usage,
    descriptor: providerDescriptors[USAGE_TO_ADAPTER[usage.provider] ?? usage.provider],
    onBalanceSaved: () => {}, onDeactivate: () => {}, deactivating: false,
  }));
  assert.doesNotMatch(html, /<details open=""/);
  assert.doesNotMatch(html, /<input[^>]*type="number"[^>]*>/);
});

test("generic balance writes send only the current amount; clear uses DELETE", async (t) => {
  const requests: Array<{ url: string; method: string; body: unknown }> = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(null, { status: 204 });
  });
  await balanceRequest(report, 75.5);
  await balanceRequest(report, null);
  assert.deepEqual(requests, [
    { url: "/api/chat/proxy/v1/usage/sample/balance", method: "PUT", body: { amount_usd: 75.5 } },
    { url: "/api/chat/proxy/v1/usage/sample/balance", method: "DELETE", body: null },
  ]);
});
