import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProviderUsageDetails } from "../ContextPill";
import { ProviderQuota } from "../ProviderQuota";
import { ProviderAccountCard } from "../../providers/ProviderConnections";
import ProviderBalanceControl from "../../providers/ProviderBalanceControl";
import type { ProviderDescriptor } from "../../providers/useProviders";
import { bannerQuotas, formatUsd, usageAccessPath } from "./providerQuota";
import { usageQueryOptions, type ProviderUsage, type UsageLimit } from "../useUsage";

const limit = (used_pct: number | null, active = false, window = "7d"): UsageLimit => ({
  id: String(used_pct), label: window, used_pct, active,
  resets_at: null, window, severity: null,
});
const snapshot = (limits: UsageLimit[]): ProviderUsage => ({
  provider: "openai_chatgpt", display_name: "ChatGPT", backend: null,
  kind: "subscription_windows", available: true, status: "ok",
  error: null, fetched_at: null, cached: true, limits,
});

test("old usage endpoints cannot turn access-path requests into aggregate or OAuth quota", async (t) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
    providers: [snapshot([limit(85, true, "5h")])],
  })));
  try {
    await assert.rejects(client.fetchQuery(usageQueryOptions("bot", null, "unknown")), /service version/);
    await assert.rejects(client.fetchQuery(usageQueryOptions("bot", null, "anthropic-api")), /API balance needs the llm-bawt update/);
    assert.equal(client.getQueryData(usageQueryOptions("bot", null, "unknown").queryKey), undefined);
  } finally {
    client.clear();
  }
});

test("old OAuth reports retain subscription windows without borrowing another path", async (t) => {
  const oldClaude = {
    provider: "claude", display_name: "Claude", backend: "claude-code",
    available: true, status: "ok", error: null, fetched_at: 1792944000, cached: false,
    limits: [
      { id: "session_5h", label: "5-hour limit", used_pct: 2, used: null, limit: null,
        unit: null, resets_at: 1792968599, window: "5h", severity: "normal", active: false },
      { id: "weekly_all", label: "Weekly · all models", used_pct: 88, used: null,
        limit: null, unit: null, resets_at: 1793041199, window: "7d", severity: "warning", active: true },
    ],
  };
  const oldChatGpt = { ...oldClaude, provider: "openai_chatgpt", display_name: "ChatGPT" };
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    assert.match(url, /provider=(claude|openai_chatgpt)/);
    assert.doesNotMatch(url, /access_path=/);
    return new Response(JSON.stringify(url.includes("provider=claude") ? oldClaude : oldChatGpt));
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    const claude = await client.fetchQuery(usageQueryOptions("bot", null, "anthropic-oauth"));
    const chatGpt = await client.fetchQuery(usageQueryOptions("bot", null, "openai-oauth"));
    assert.equal(claude.kind, "subscription_windows");
    assert.equal(chatGpt.kind, "subscription_windows");
    assert.deepEqual(pcts(claude), ["5h 2", "7d 88"]);
    assert.equal(chatGpt.provider, "openai_chatgpt");
  } finally {
    client.clear();
  }
});

test("old Claude OAuth report cannot pass as Anthropic API spend", async (t) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
    provider: "claude", display_name: "Claude", available: true, status: "ok",
    limits: [limit(88, true, "7d")],
  })));
  try {
    await assert.rejects(client.fetchQuery(usageQueryOptions("bot", null, "anthropic-api")), /API balance needs the llm-bawt update/);
    assert.equal(client.getQueryData(usageQueryOptions("bot", null, "anthropic-api").queryKey), undefined);
  } finally {
    client.clear();
  }
});

test("a malformed or forged API balance fails closed", async (t) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
    provider: "anthropic_api", display_name: "Anthropic API", kind: "spend",
    available: true, status: "ok", limits: [], balance_supported: true,
    balance: { amount_usd: 157, remaining_usd: "999", used_usd: 0, as_of: 1_760_000_000,
      source: "bawt_recorded_estimate" },
  })));
  try {
    await assert.rejects(client.fetchQuery(usageQueryOptions("bot", null, "anthropic-api")), /API balance needs the llm-bawt update/);
  } finally {
    client.clear();
  }
});

test("prepaid Moonshot balance has no percentage and is not a subscription quota", async (t) => {
  const credit = {
    provider: "moonshot", display_name: "Moonshot · Kimi", backend: "claude-code",
    available: true, status: "ok", error: null, fetched_at: 1792944000, cached: false,
    limits: [{ id: "credit_balance", label: "Available credit", used_pct: null,
      used: null, limit: 49.53, unit: "USD", resets_at: null, window: null,
      severity: "normal", active: true }],
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    assert.match(String(input), /access_path=moonshot-anthropic/);
    requests++;
    return new Response(JSON.stringify(requests === 1 ? credit : requests === 2
      ? { ...credit, kind: "subscription_windows" }
      : { ...credit, kind: "balance", limits: [], balance_supported: true,
        balance: { amount_usd: null, remaining_usd: 49.53, used_usd: null, as_of: null, source: "provider_reported" } }));
  });
  try {
    await assert.rejects(client.fetchQuery(usageQueryOptions("bot", null, "moonshot-anthropic")), /API balance needs/);
    assert.equal(client.getQueryData(usageQueryOptions("bot", null, "moonshot-anthropic").queryKey), undefined);
    await assert.rejects(client.fetchQuery(usageQueryOptions("bot", null, "moonshot-anthropic")), /API balance needs/);
    const current = await client.fetchQuery(usageQueryOptions("bot", null, "moonshot-anthropic"));
    assert.equal(current.balance?.remaining_usd, 49.53);
    assert.equal(current.balance?.amount_usd, null);
    assert.equal(usageQueryOptions("bot", null, "moonshot-anthropic").staleTime({ state: { data: current } }), 0);
    assert.equal(requests, 3);
  } finally {
    client.clear();
  }
});

test("new API providers require a balance and an exact resolved access path", async (t) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const report = {
    provider: "new-provider", display_name: "New provider", kind: "balance",
    available: true, status: "ok", limits: [], balance_supported: true,
    balance: { amount_usd: 12, remaining_usd: 10, used_usd: 2, as_of: 1_760_000_000,
      source: "bawt_recorded_estimate" },
  };
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify(
    ++calls === 1 ? report : { ...report, access_path_key: "new-api" })));
  try {
    await assert.rejects(client.fetchQuery(usageQueryOptions("bot", null, "new-api")), /service version/);
    const current = await client.fetchQuery(usageQueryOptions("bot", null, "new-api"));
    assert.equal(current.balance?.remaining_usd, 10);
    assert.equal(calls, 2);
  } finally {
    client.clear();
  }
});

test("account balance reads work without a bot and reject a different provider", async (t) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const requested = "sample_api";
  const options = usageQueryOptions(null, requested);
  const report = { provider: requested, display_name: "Sample API", kind: "balance",
    available: true, status: "ok", limits: [], balance_supported: true, balance: null };
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    assert.match(String(input), /provider=sample_api/);
    return new Response(JSON.stringify(++calls === 1 ? { ...report, provider: "other" } : report));
  });
  try {
    assert.equal(options.enabled, true);
    await assert.rejects(client.fetchQuery(options), /service version/);
    assert.equal((await client.fetchQuery(options)).provider, requested);
    assert.equal(calls, 2);
  } finally {
    client.clear();
  }
});

test("connected API accounts show the shared form in Models and inline chip popover", () => {
  const client = new QueryClient();
  const report: ProviderUsage = { provider: "sample_api", display_name: "Sample API", backend: null,
    kind: "balance", access_path_key: "sample-api", available: true, status: "ok", error: null,
    fetched_at: 100, cached: false, limits: [], balance_supported: true, manual_balance_supported: true, balance: null };
  const descriptor: ProviderDescriptor = { id: "sample-api", label: "Sample API", auth_methods: ["api_key"],
    connection: { provider: "sample-api", status: "connected", auth_method: "api_key",
      account: null, meta: {}, connected: true, connected_at: null, updated_at: null } };
  client.setQueryData(usageQueryOptions(null, "sample_api").queryKey, report);
  client.setQueryData(usageQueryOptions("bot", null, "sample-api").queryKey, report);
  try {
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement("div", null,
        createElement(ProviderAccountCard, { descriptor }),
        createElement(ProviderQuota, { selectedBot: "bot", model: "model@sample-api", modelLabel: "Model", provider: null }),
        createElement(ProviderUsageDetails, { selectedBot: "bot", model: "model@sample-api", withIcon: true }))));
    assert.match(html, /No balance set/);
    assert.match(html, /Set balance as of now/);
    assert.match(html, /API: set balance/);
    assert.match(html, /text-cyan-300 underline decoration-cyan-300/);
    assert.match(html, /Current balance.*?Set as of now/s);
    assert.match(html, /Manage balance in Quotas/);
  } finally {
    client.clear();
  }
});

test("native API credit can refresh but cannot be overwritten with a manual anchor", () => {
  const native: ProviderUsage = {
    provider: "native", display_name: "Native credit", backend: null,
    kind: "balance", access_path_key: "native-api", available: true, status: "ok", error: null,
    fetched_at: 100, cached: false, limits: [], balance_supported: true,
    manual_balance_supported: false, balance: { amount_usd: null, remaining_usd: 42,
      used_usd: null, as_of: null, source: "provider_reported" },
  };
  const html = renderToStaticMarkup(createElement(ProviderBalanceControl, { provider: native, onSaved: () => {} }));
  assert.match(html, /Refresh balance/);
  assert.doesNotMatch(html, /Set balance as of now|type="number"/);
  const client = new QueryClient();
  client.setQueryData(usageQueryOptions("bot", null, "native-api").queryKey, { ...native, balance: null });
  try {
    const chip = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(ProviderQuota, { selectedBot: "bot", model: "model@native-api", modelLabel: "Model", provider: null })));
    assert.match(chip, /API: unavailable/);
    assert.doesNotMatch(chip, /API: set balance/);
  } finally { client.clear(); }
});

test("bot and provider queries cache only resolved subscription windows", () => {
  const subscription = snapshot([limit(42, true)]);
  const balance = { ...subscription, kind: "balance" as const, balance_supported: true, limits: [] };
  const botQuery = usageQueryOptions("bot");
  const providerQuery = usageQueryOptions("bot", "openai_chatgpt");
  assert.equal(botQuery.staleTime({ state: { data: subscription } }), 120_000);
  assert.equal(providerQuery.staleTime({ state: { data: subscription } }), 120_000);
  assert.equal(botQuery.staleTime({ state: { data: balance } }), 0);
  assert.equal(providerQuery.staleTime({ state: { data: balance } }), 0);
  assert.equal(botQuery.staleTime({ state: {} }), 0);
});

test("old single-provider responses cannot mislabel a bot-bound API path", async (t) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
    ...snapshot([limit(87, true, "7d")]), kind: undefined,
  })));
  try {
    await assert.rejects(client.fetchQuery(usageQueryOptions("bot")), /service version/);
  } finally {
    client.clear();
  }
});

const pcts = (data: ProviderUsage | null) => bannerQuotas(data).map((q) => `${q.window} ${q.used_pct}`);

test("banner shows 5-hour and weekly when both apply (live Claude shape)", () => {
  // Anthropic flags weekly as binding; the 5-hour window must still show.
  const claude = snapshot([
    limit(13, false, "5h"),
    { ...limit(54, true), id: "weekly_all" },
    { ...limit(70), id: "weekly_sonnet" },
  ]);
  assert.deepEqual(pcts(claude), ["5h 13", "7d 54"]);
});

test("banner shows only the windows a plan has (Prolite: weekly only)", () => {
  assert.deepEqual(pcts(snapshot([{ ...limit(16, true), id: "weekly_all" }])), ["7d 16"]);
  assert.deepEqual(pcts(snapshot([limit(9, true, "5h")])), ["5h 9"]);
  // Unknown 5h usage is not shown as a 5h window.
  assert.deepEqual(pcts(snapshot([limit(null, false, "5h"), limit(54, true)])), ["7d 54"]);
});

test("providers without 5h/7d windows fall back to most-used active window", () => {
  assert.deepEqual(pcts(snapshot([limit(90, false, "30d"), limit(14, true, "30d")])), ["30d 14"]);
  assert.deepEqual(pcts(snapshot([limit(12, false, "1d"), limit(80, false, "1d")])), ["1d 80"]);
  assert.deepEqual(pcts(snapshot([limit(0, true, "1d"), limit(null, true, "1d")])), ["1d 0"]);
});

test("unknown or unavailable usage never implies zero", () => {
  assert.deepEqual(bannerQuotas(snapshot([limit(null), limit(NaN)])), []);
  assert.deepEqual(bannerQuotas(snapshot([])), []);
  assert.deepEqual(bannerQuotas(null), []);
  assert.deepEqual(bannerQuotas({ ...snapshot([limit(14)]), available: false }), []);
});

test("turn route is frozen access path, never guessed from a model family", () => {
  assert.equal(usageAccessPath("gpt-6-astra@openai-oauth"), "openai-oauth");
  assert.equal(usageAccessPath("claude-opus@anthropic-api"), "anthropic-api");
  assert.equal(usageAccessPath("claude-opus@anthropic-oauth", "anthropic-api"), "anthropic-api");
  assert.equal(usageAccessPath("openai_chatgpt/gpt-6-astra"), "unknown");
  assert.equal(usageAccessPath("claude-opus"), "unknown");
  assert.equal(usageAccessPath(null), null);
  assert.equal(formatUsd(3.75), "$3.75");
});

test("many banners and the popover share one request across bots for the same provider", async (t) => {
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    requests++;
    const api = String(input).includes("access_path=anthropic-api");
    return new Response(JSON.stringify(api
      ? { ...snapshot([]), provider: "anthropic_api", display_name: "Anthropic API", kind: "spend", balance_supported: true }
      : snapshot([limit(14, true)])));
  });
  const client = new QueryClient();
  try {
    const opts = usageQueryOptions("first", null, "openai-oauth");
    await Promise.all(Array.from({ length: 20 }, () => client.fetchQuery(opts)));
    await client.fetchQuery(usageQueryOptions("second", null, "openai-oauth"));
    assert.equal(requests, 1);
    await client.fetchQuery(usageQueryOptions("first", null, "anthropic-api"));
    assert.equal(requests, 2);
    assert.equal(opts.refetchOnWindowFocus, false);
    assert.equal(opts.refetchOnReconnect, false);
  } finally {
    client.clear();
  }
});
