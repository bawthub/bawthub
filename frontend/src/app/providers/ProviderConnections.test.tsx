import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProviderUsageDetails } from "@/app/chat/ContextPill";
import { usageQueryOptions, type ProviderUsage } from "@/app/chat/useUsage";
import { ApiKeyFlow, balanceProviderForAccount, connectedAccountText, ProviderAccountCard } from "./ProviderConnections";
import { adaptersForVendor, providersApi, type ProviderDescriptor } from "./useProviders";

const descriptor: ProviderDescriptor = {
  id: "x", label: "X (Twitter)", auth_methods: ["api_key"], category: "search",
  credential_label: "Bearer token", credential_help: "App-only token. Searches spend X API credits.",
  setup_url: "https://console.x.com/", description: "Optional, read-only search. Separate from xAI/Grok.",
  connection: { provider: "x", status: "disconnected", auth_method: null, account: null,
    meta: {}, connected: false, connected_at: null, updated_at: null },
};

test("X card clearly identifies optional search rather than a model connection", () => {
  const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>
    <ProviderAccountCard descriptor={descriptor} />
  </QueryClientProvider>);
  assert.match(html, /X \(Twitter\)/);
  assert.match(html, /Optional, read-only search/);
  assert.match(html, /Separate from xAI\/Grok/);
  assert.match(html, /Connect/);
  assert.deepEqual(adaptersForVendor("xai"), ["xai", "xai-management"]);
  assert.deepEqual(adaptersForVendor("local"), ["ollama", "llama-server"]);
  assert.deepEqual(adaptersForVendor("anthropic"), ["claude", "anthropic-api", "anthropic-admin"]);
  assert.deepEqual(adaptersForVendor("x"), []);
  // TASK-1476: the bridge-proxy key vendors show their connect card.
  assert.deepEqual(adaptersForVendor("zai"), ["zai"]);
  assert.deepEqual(adaptersForVendor("kimi"), ["kimi-coding"]);
  assert.deepEqual(adaptersForVendor("Moonshot"), ["moonshot"]);
});

test("connected pay-per-token accounts show balance and the shared reset form on Models and chat", () => {
  const account: ProviderDescriptor = {
    ...descriptor, id: "sample-api", label: "Sample API", category: undefined,
    connection: { ...descriptor.connection, provider: "sample-api", status: "connected",
      connected: true, auth_method: "api_key" },
  };
  assert.equal(balanceProviderForAccount(account), "sample_api");
  assert.equal(balanceProviderForAccount(descriptor), null, "search credentials never get balance controls");
  assert.equal(balanceProviderForAccount({ ...account, category: "usage" }), null);
  const report: ProviderUsage = {
    provider: "sample_api", display_name: "Sample API", backend: null, kind: "balance",
    access_path_key: "sample-api", available: true, status: "ok", error: null,
    fetched_at: 100, cached: false, limits: [], balance_supported: true, manual_balance_supported: true, balance: null,
  };
  const client = new QueryClient();
  client.setQueryData(usageQueryOptions(null, "sample_api").queryKey, report);
  client.setQueryData(usageQueryOptions("bot", null, "sample-api").queryKey, report);
  try {
    const models = renderToStaticMarkup(<QueryClientProvider client={client}>
      <ProviderAccountCard descriptor={account} />
    </QueryClientProvider>);
    const chat = renderToStaticMarkup(<QueryClientProvider client={client}>
      <ProviderUsageDetails selectedBot="bot" model="model@sample-api" withIcon />
    </QueryClientProvider>);
    assert.match(models, /No balance set/);
    assert.match(models, /Set balance as of now/);
    assert.match(chat, /Current balance.*?Set as of now/s);
    assert.match(chat, /Manage balance in Quotas/);
    const credited = { ...report, balance: { amount_usd: 80, remaining_usd: 73.5,
      used_usd: 6.5, as_of: 50, source: "bawt_recorded_estimate" as const } };
    client.setQueryData(usageQueryOptions(null, "sample_api").queryKey, credited);
    const updated = renderToStaticMarkup(<QueryClientProvider client={client}>
      <ProviderAccountCard descriptor={account} />
    </QueryClientProvider>);
    assert.match(updated, /\$73\.50 left/);
    assert.match(updated, /Set balance as of now/, "the same control also re-syncs existing credit");
  } finally {
    client.clear();
  }
});

test("X reuses masked key flow with bearer label, instructions and console link", () => {
  const html = renderToStaticMarkup(<ApiKeyFlow providerId="x" credentialLabel={descriptor.credential_label}
    credentialHelp={descriptor.credential_help} setupUrl={descriptor.setup_url} />);
  assert.match(html, /type="password"/);
  assert.match(html, /for="provider-key-x"/);
  assert.match(html, /aria-label="Bearer token"/);
  assert.match(html, /Searches spend X API credits/);
  assert.match(html, /https:\/\/console.x.com\//);
  assert.match(html, /stored encrypted server-side/);
});

test("existing model key flow keeps its default label", () => {
  const html = renderToStaticMarkup(<ApiKeyFlow providerId="xai" />);
  assert.match(html, /aria-label="API key"/);
});

test("healthy expiry uses the connected auth method, not the available methods", (t) => {
  const now = Date.parse("2026-11-08T12:00:00Z");
  t.mock.method(Date, "now", () => now);
  const client = new QueryClient();
  const account: ProviderDescriptor = {
    ...descriptor,
    auth_methods: ["cli_oauth", "api_key"],
    connection: { ...descriptor.connection, connected: true, status: "connected", auth_method: "api_key" },
    health: { state: "ok", detail: null, expires_at: now + 30 * 86400_000,
      last_refresh_at: now - 3600_000, fix: null },
  };
  const render = (value: ProviderDescriptor) => renderToStaticMarkup(
    <QueryClientProvider client={client}><ProviderAccountCard descriptor={value} /></QueryClientProvider>,
  );
  try {
    const staticToken = render(account);
    assert.match(staticToken, /token expires in (?:<!-- -->)?30d/);
    assert.doesNotMatch(staticToken, /renews|renewed|auto-renew/);
    assert.doesNotMatch(render({ ...account, health: { ...account.health!, expires_at: null } }),
      /token expires|renews|renewed|auto-renew/);

    const oauth = { ...account, auth_methods: ["api_key", "cli_oauth"],
      connection: { ...account.connection, auth_method: "cli_oauth" } };
    const renewed = render(oauth);
    assert.match(renewed, /token renews in (?:<!-- -->)?30d/);
    assert.match(renewed, /last renewed/);
    assert.doesNotMatch(renewed, /token expires/);
    assert.match(render({ ...oauth, health: { ...oauth.health!, last_refresh_at: null } }), /auto-renew ok/);
  } finally {
    client.clear();
  }
});

test("GitHub PAT reuses masked credentials and never displays inference credit", () => {
  const github: ProviderDescriptor = {
    ...descriptor, id: "github", label: "GitHub", category: "git",
    credential_label: "GitHub personal access token",
    credential_help: "Fine-grained token with Contents: Read for your repositories.",
    connection: { ...descriptor.connection, provider: "github", status: "connected",
      connected: true, auth_method: "api_key", account: "test-user" },
  };
  assert.equal(balanceProviderForAccount(github), null);
  const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>
    <ProviderAccountCard descriptor={github} />
  </QueryClientProvider>);
  assert.match(html, /GitHub/);
  assert.doesNotMatch(html, /API credit left/);
  const form = renderToStaticMarkup(<ApiKeyFlow providerId="github"
    credentialLabel={github.credential_label} credentialHelp={github.credential_help} />);
  assert.match(form, /type="password"/);
  assert.match(form, /GitHub personal access token/);
  assert.match(form, /Contents: Read/);
});

test("every saved login can be disconnected, a broken one too; a never-connected row can't", () => {
  const render = (status: string, health: ProviderDescriptor["health"]) => renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}><ProviderAccountCard descriptor={{
      ...descriptor, label: "Sample app", category: undefined, auth_methods: ["browser_oauth"], health,
      connection: { ...descriptor.connection, status, connected: status === "connected" },
    }} /></QueryClientProvider>);
  const broken = { state: "broken" as const, detail: "Reconnect this account.", expires_at: null, last_refresh_at: null, fix: "reconnect" };
  for (const status of ["connected", "plan_disabled", "error"]) {
    assert.match(render(status, broken), /aria-label="Disconnect Sample app"/, status);
  }
  const none = render("disconnected", { ...broken, state: "unconfigured", detail: "not connected", fix: null });
  assert.doesNotMatch(none, /aria-label="Disconnect/);
  assert.match(none, />not connected</);
  assert.doesNotMatch(none, /connection error|Reconnect this account/);
});

test("X saves and disconnects using the canonical provider API", async (t) => {
  const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push([url, init]);
    return new Response(JSON.stringify({ status: "connected" }), { status: 200 });
  });
  await providersApi.setApiKey("x", "test-token");
  await providersApi.disconnect("x");
  assert.equal(calls[0][0], "/api/chat/proxy/v1/providers/x/connect/api-key");
  assert.equal(calls[0][1]?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0][1]?.body)), { api_key: "test-token" });
  assert.equal(calls[1][0], "/api/chat/proxy/v1/providers/x");
  assert.equal(calls[1][1]?.method, "DELETE");
});

test("a connected account shows an email or name, never a raw account UUID", () => {
  assert.equal(connectedAccountText("owner@example.com"), "owner@example.com");
  assert.equal(connectedAccountText("123e4567-e89b-42d3-a456-426614174000"), "connected");
  assert.equal(connectedAccountText(" 123E4567-E89B-42D3-A456-426614174000 "), "connected");
  assert.equal(connectedAccountText(null), "connected");
  assert.equal(connectedAccountText(""), "connected");
});
