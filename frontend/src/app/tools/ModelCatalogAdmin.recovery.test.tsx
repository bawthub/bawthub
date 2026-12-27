import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { toolsApi } from "./api";
import { providersApi } from "@/app/providers/useProviders";
import { savePendingBrowserLogin } from "@/app/providers/browserOauthPending";

const window = new Window({ url: "http://localhost/tools/settings/models" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const STORAGE = "bawthub.models.providerExpansion";
const accounts = [{
  id: "chatgpt-app", label: "Fixture ChatGPT", auth_methods: ["browser_oauth"],
  connection: { provider: "chatgpt-app", status: "disconnected", connected: false,
    auth_method: null, account: null, meta: {}, connected_at: null, updated_at: null },
}];
const access = ["openai", "anthropic"].map((vendor, index) => ({
  id: index + 1, key: vendor, vendor, protocol: "chat-completions",
  auth_mechanism: "oauth", base_url: null, engine_kind: null,
}));
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });

test("actual Models component resumes saved-closed provider once; unrelated toggles never persist the temporary recovery open", async t => {
  const unexpected: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown) => {
    if (url === "/api/media/models") {
      return new Response(JSON.stringify({ models: [], defaults: { image: null, video: null } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url === "/api/admin-access") return new Response(JSON.stringify({ isAdmin: true }), { status: 200, headers: { "content-type": "application/json" } });
    unexpected.push(String(url)); throw new Error("offline harness: unexpected request");
  });
  t.mock.method(toolsApi, "getCatalogModels", async () => ({ models: [] }));
  t.mock.method(toolsApi, "getModelAccessPaths", async () => ({ access_paths: access.map(item => ({ ...item })) }));
  t.mock.method(toolsApi, "getModelEndpoints", async () => ({ endpoints: [] }));
  t.mock.method(toolsApi, "getAllBotProfiles", async () => ({ profiles: [] }));
  t.mock.method(toolsApi, "getRuntimeSettings", async () => ({ settings: [] }));
  t.mock.method(providersApi, "list", async () => accounts.map(a => ({ ...a })));
  const start = t.mock.method(providersApi, "startBrowserLogin", async () => {
    throw new Error("resumption must not start login");
  });
  t.mock.method(providersApi, "cancelBrowserLogin", async () => ({}));
  window.localStorage.setItem(STORAGE, JSON.stringify({ openai: false, anthropic: false }));
  savePendingBrowserLogin("chatgpt-app", { session_id: "review-fixture", expires_at: Date.now() + 60_000 });
  const { default: ModelCatalogAdmin } = await import("./ModelCatalogAdmin");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const render = () => act(async () => root.render(
    <QueryClientProvider client={client}><MemoryRouter><ModelCatalogAdmin /></MemoryRouter></QueryClientProvider>,
  ));
  const toggle = (vendor: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("article > button"))
    .find(button => button.textContent?.includes(vendor))!;
  try {
    await render(); await settle(); await settle();
    assert.equal(toggle("OpenAI").getAttribute("aria-expanded"), "true");
    assert.match(host.textContent!, /pending sign-in was restored/);
    assert.equal(start.mock.callCount(), 0);
    assert.deepEqual(JSON.parse(window.localStorage.getItem(STORAGE)!), { openai: false, anthropic: false });
    await act(async () => toggle("Anthropic").click());
    // TASK-2096: the recovery open is not saved by an unrelated toggle.
    assert.deepEqual(JSON.parse(window.localStorage.getItem(STORAGE)!), { openai: false, anthropic: true });
    assert.equal(toggle("OpenAI").getAttribute("aria-expanded"), "true", "recovery open survives an unrelated toggle");
    await act(async () => toggle("OpenAI").click());
    assert.equal(toggle("OpenAI").getAttribute("aria-expanded"), "false", "one click closes a recovery-opened group");
    assert.deepEqual(JSON.parse(window.localStorage.getItem(STORAGE)!), { openai: false, anthropic: true });
    access.push({ ...access[0], id: 3, key: "xai", vendor: "xai" });
    await act(async () => { await client.invalidateQueries({ queryKey: ["model-catalog"] }); });
    await settle();
    assert.ok(toggle("xAI"), "changed provider data forces recovery effect to rerun");
    assert.equal(toggle("OpenAI").getAttribute("aria-expanded"), "false", "one-shot ref respects a manual collapse after refresh");
    assert.equal(start.mock.callCount(), 0);
    assert.deepEqual(unexpected, []);
  } finally {
    await act(async () => root.unmount()); client.clear(); host.remove();
    window.sessionStorage.clear(); window.localStorage.clear();
  }
});

test("a catalog read that fails shows only the error, and Retry loads it", async t => {
  let down = true;
  t.mock.method(toolsApi, "getCatalogModels", async () => {
    if (down) throw new Error("catalog down");
    return { models: [] };
  });
  t.mock.method(toolsApi, "getModelAccessPaths", async () => ({ access_paths: [] }));
  t.mock.method(toolsApi, "getModelEndpoints", async () => ({ endpoints: [] }));
  t.mock.method(toolsApi, "getAllBotProfiles", async () => ({ profiles: [] }));
  t.mock.method(toolsApi, "getRuntimeSettings", async () => ({ settings: [] }));
  t.mock.method(providersApi, "list", async () => []);
  const { default: ModelCatalogAdmin } = await import("./ModelCatalogAdmin");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}><MemoryRouter><ModelCatalogAdmin /></MemoryRouter></QueryClientProvider>,
    ));
    await settle(); await settle();
    assert.match(host.textContent!, /Couldn't load models: catalog down/);
    assert.doesNotMatch(host.textContent!, /Loading models|No bots yet|Model library/);
    down = false;
    const retry = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "Retry")!;
    await act(async () => retry.click());
    await settle(); await settle();
    assert.doesNotMatch(host.textContent!, /Couldn't load models/);
    assert.match(host.textContent!, /Model library/);
  } finally {
    await act(async () => root.unmount()); client.clear(); host.remove();
  }
});
