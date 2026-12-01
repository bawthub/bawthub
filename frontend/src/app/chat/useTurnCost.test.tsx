import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { computeCost, useTurnCost } from "./useTurnCost";
import { useTurnProvider } from "./usage/turnProvider";
import { ProviderQuota } from "./ProviderQuota";
import { TurnStats } from "./TurnStats";
import { UsagePopover } from "./ContextPill";
import { usageQueryOptions } from "./useUsage";
import type { TokenUsage, TurnAccessPath } from "./messageTypes";

const model = "gpt-6.1-sol";
const usage: TokenUsage = { input_tokens: 100_000, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 0 };
const path = (key: string, mode?: TurnAccessPath["billing_mode"]): TurnAccessPath => ({
  key, vendor: "openai", protocol: "responses", auth_mechanism: "oauth", ...(mode ? { billing_mode: mode } : {}),
});
const prices = new Map([
  [`${model}@metered`, { input: 3, output: 6 }],
  [`${model}@openai-chatgpt-app`, { input: 3, output: 6 }],
  [`${model}@openai-oauth`, { input: 3, output: 6 }],
]);
function client(paths: TurnAccessPath[] = []) {
  const c = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  c.setQueryData(["model-catalog", "access-paths"], { access_paths: paths });
  c.setQueryData(["turn-cost", "model-prices"], prices);
  return c;
}
function Probe({ u, refModel }: { u: TokenUsage; refModel: string | null }) {
  const cost = useTurnCost(u, "fixture", refModel);
  const provider = useTurnProvider(refModel, u.access_path);
  return <output>{JSON.stringify({ ...cost, provider })}</output>;
}
function resolve(u: TokenUsage, refModel: string | null, paths: TurnAccessPath[] = []) {
  const c = client(paths);
  try {
    const html = renderToStaticMarkup(<QueryClientProvider client={c}><Probe u={u} refModel={refModel} /></QueryClientProvider>);
    return JSON.parse(html.replace(/^<output>|<\/output>$/g, "").replaceAll("&quot;", '"'));
  } finally { c.clear(); }
}

for (const key of ["openai-chatgpt-app", "openai-oauth", "coding-key"] ) {
  test(`${key}: subscription suppresses reported AND cached computed dollars`, () => {
    const access = { ...path(key, "subscription"), auth_mechanism: key === "coding-key" ? "api_key" : "oauth" };
    for (const reported of [undefined, 0.3]) {
      const result = resolve({ ...usage, total_cost_usd: reported, access_path: access }, `${model}@${key}`);
      assert.equal(result.usd, null);
      assert.equal(result.estimated, false);
      assert.equal(result.provider.billingMode, "subscription");
    }
  });
}

test("metered routes retain SDK totals and token-price estimates, independent of auth kind", () => {
  const access = path("metered", "metered");
  assert.deepEqual(resolve({ ...usage, total_cost_usd: 0.42, access_path: access }, `${model}@metered`).usd, 0.42);
  const estimate = resolve({ ...usage, access_path: access }, `${model}@metered`);
  assert.equal(estimate.usd, 0.3);
  assert.equal(estimate.estimated, true);
  assert.equal(computeCost(usage, null), null);
});

test("frozen billing wins over edited catalog; legacy snapshot supplements only its own key", () => {
  assert.equal(resolve({ ...usage, total_cost_usd: 0.3, access_path: path("metered", "subscription") },
    `${model}@metered`, [path("metered", "metered")]).usd, null);
  const result = resolve({ ...usage, total_cost_usd: 0.3, access_path: path("openai-chatgpt-app") },
    `${model}@metered`, [path("openai-chatgpt-app", "subscription"), path("metered", "metered")]);
  assert.equal(result.usd, null);
  assert.equal(result.provider.route, "ChatGPT app");
  assert.equal(result.provider.key, "openai-chatgpt-app");
  assert.equal(resolve({ ...usage, access_path: path("openai-oauth", "metered") }, `${model}@metered`).usd, null,
    "conflicting model ref must not borrow another route's prices");
});

test("unknown and legacy turns stay unpriced and never borrow a current bot model", () => {
  for (const ref of [null, "legacy-model", `${model}@unknown`]) {
    assert.equal(resolve({ ...usage, total_cost_usd: 0.3 }, ref, [path("metered", "metered")]).usd, null);
  }
  assert.equal(resolve({ ...usage, total_cost_usd: 0.3, access_path: path("metered", "unknown") },
    `${model}@metered`, [path("metered", "metered")]).usd, null);
});

test("live route metadata and old snapshots use the same catalog billing capability", () => {
  for (const access of [undefined, path("openai-chatgpt-app")]) {
    assert.equal(resolve({ ...usage, total_cost_usd: 0.3, access_path: access }, `${model}@openai-chatgpt-app`,
      [path("openai-chatgpt-app", "subscription")]).usd, null);
  }
  assert.equal(resolve({ ...usage, total_cost_usd: 0.42, access_path: path("metered") }, `${model}@metered`,
    [path("metered", "metered")]).usd, 0.42);
});

test("same model has visibly distinct route labels, including compact and accessible text", () => {
  for (const [key, label, compact] of [["openai-chatgpt-app", "ChatGPT app", "ChatGPT app"], ["openai-oauth", "Codex subscription", "Codex sub"]]) {
    const c = client();
    c.setQueryData(usageQueryOptions("fixture", null, key).queryKey, {
      provider: "unavailable", display_name: "Usage unavailable", kind: "subscription_windows", status: "not_implemented", limits: [],
    });
    const provider = resolve({ ...usage, access_path: path(key, "subscription") }, `${model}@${key}`).provider;
    const html = renderToStaticMarkup(<QueryClientProvider client={c}>
      <ProviderQuota model={`${model}@${key}`} modelLabel={model} selectedBot="fixture" provider={provider} />
    </QueryClientProvider>);
    assert.ok(html.includes(`aria-label="OpenAI · ${label} · ${model} · Show current account usage"`));
    assert.ok(html.includes(`</span>${compact}</span>`), "route is not hidden behind wide-only CSS");
    assert.ok(html.includes(model));
    assert.doesNotMatch(html, /flex-wrap/);
    c.clear();
  }
});

test("subscription dollars disappear in banner and expanded usage while token stats remain", () => {
  const c = client();
  const u = { ...usage, total_cost_usd: 0.3, access_path: path("openai-chatgpt-app", "subscription") };
  const html = renderToStaticMarkup(<QueryClientProvider client={c}>
    <TurnStats model={`${model}@openai-chatgpt-app`} usage={u} selectedBot="fixture" durationLabel="3s" toolCount={2} />
    <UsagePopover usage={u} selectedBot="fixture" model={`${model}@openai-chatgpt-app`} className="" />
  </QueryClientProvider>);
  assert.doesNotMatch(html, /\$0\.30|aria-label="Cost:|Cost \(est\.\)/);
  assert.match(html, /Context: 100\.0k tokens|100,000/);
  assert.match(html, /Duration: 3s/);
  assert.match(html, /2 tool calls/);
  c.clear();
});

test("mounted model/route/token changes never retain a stale cost or fetch another bot's turn", async t => {
  const window = new Window({ url: "http://localhost/" });
  const saved = new Map(["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT"].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
    navigator: { configurable: true, value: window.navigator }, IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected network"); });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); const c = client();
  const render = async (u: TokenUsage, refModel: string | null) => {
    await act(async () => root.render(<QueryClientProvider client={c}><Probe u={u} refModel={refModel} /></QueryClientProvider>));
    return JSON.parse(host.textContent ?? "{}");
  };
  try {
    assert.equal((await render({ ...usage, access_path: path("metered", "metered") }, `${model}@metered`)).usd, 0.3);
    assert.equal((await render({ ...usage, input_tokens: 200_000, access_path: path("metered", "metered") }, `${model}@metered`)).usd, 0.6);
    assert.equal((await render({ ...usage, total_cost_usd: 0.3, access_path: path("openai-chatgpt-app", "subscription") }, `${model}@openai-chatgpt-app`)).usd, null);
    assert.equal((await render({ ...usage, access_path: path("metered", "metered") }, `unpriced@metered`)).usd, null);
    assert.equal((await render(usage, null)).usd, null);
    assert.equal(fetch.mock.callCount(), 0);
  } finally {
    await act(async () => root.unmount()); host.remove(); c.clear(); await window.happyDOM.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
