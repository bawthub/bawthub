import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { savePendingBrowserLogin } from "../providers/browserOauthPending";
import { providersApi, type ProviderDescriptor } from "../providers/useProviders";
import type { ModelAccessPath, ModelEndpoint } from "../tools/api-types";
import { SetupProviderAccounts } from "./SetupProviderAccounts";
import { selectedModelIssue } from "./connectionValidation";

const window = new Window({ url: "http://localhost/setup" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const descriptor: ProviderDescriptor = {
  id: "test-api", label: "Example API", auth_methods: ["api_key"],
  connection: { provider: "test-api", status: "disconnected", auth_method: null, account: null,
    meta: {}, connected: false, connected_at: null, updated_at: null },
};
const path: ModelAccessPath = {
  id: 1, key: "test-model-api", vendor: "example", protocol: "responses", base_url: null,
  auth_mechanism: "api_key", engine_kind: null, system_prompt_overrides: {},
  connection: { provider_id: descriptor.id, label: descriptor.label, state: "unconfigured", detail: null, connected: false },
  eligibility: { eligible: false, state: "unconfigured", reason: "Add a key." },
};

test("a disconnected provider has one card whose Connect opens credentials; a ready route is selectable", async () => {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const original = providersApi.list;
  const browserAccount = { ...descriptor, id: "test-browser", label: "Browser account", auth_methods: ["browser_oauth"] };
  providersApi.list = async () => [descriptor, browserAccount, { ...descriptor, id: "usage-only", label: "Billing only", category: "usage" }];
  const picked: string[] = [];
  const render = (route: ModelAccessPath | null, selected = "", error: string | null = null) => root.render(
    <QueryClientProvider client={client}>
      <SetupProviderAccounts routes={route ? [route] : null} routesError={error} selected={selected} onSelect={(key) => picked.push(key)} onChanged={() => {}} />
    </QueryClientProvider>,
  );
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find((node) => node.textContent?.trim() === text);
  // Every model account has its card from the first render, so its pending
  // browser sign-in is restored on mount.
  savePendingBrowserLogin(browserAccount.id, { session_id: "pending-fixture", expires_at: Date.now() + 60_000 });
  try {
    await act(async () => render(path));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    assert.equal(host.textContent?.match(/Example API/g)?.length, 1);
    assert.match(host.textContent ?? "", /Browser account/, "an account with no paired route keeps its credential card");
    assert.doesNotMatch(host.textContent ?? "", /Billing only|Use for this bot/);
    const connect = button("Connect");
    assert.ok(connect);
    await act(async () => connect.click());
    const keyInput = host.querySelector('input[aria-label="API key"]');
    assert.ok(keyInput);
    assert.deepEqual(picked, [], "opening credentials is not selecting a route");
    const status = host.querySelector('[role="status"]');
    assert.ok(status);
    await act(async () => render(null, "", "Routes unavailable"));
    assert.ok(host.querySelector('input[aria-label="API key"]') === keyInput, "an open credential form survives a route error");
    assert.match(host.textContent ?? "", /Your pending sign-in was restored/);
    assert.doesNotMatch(host.textContent ?? "", /Billing only|Use for this bot/);
    assert.match(status.textContent ?? "", /Could not check/);
    const ready = { ...path, eligibility: { eligible: true, state: "ok", reason: null } };
    await act(async () => render(ready));
    assert.equal(status.textContent, "Ready to use for your bot: Example API.");
    const use = host.querySelector<HTMLButtonElement>('button[aria-label="Use for this bot: Example API"]');
    assert.ok(use);
    await act(async () => use.click());
    assert.deepEqual(picked, [path.key]);
    await act(async () => render(ready, path.key));
    assert.equal(use.getAttribute("aria-pressed"), "true");
  } finally {
    providersApi.list = original;
    await act(async () => root.unmount());
    window.sessionStorage.clear();
    client.clear();
    host.remove();
  }
});

test("a background route refresh leaves the recheck button still; only a click shows Checking", async () => {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const original = providersApi.list;
  let hold: (() => void) | undefined;
  providersApi.list = () => new Promise((resolve) => { hold = () => resolve([descriptor]); });
  let rechecks = 0;
  const render = (routes: ModelAccessPath[]) => root.render(
    <QueryClientProvider client={client}>
      <SetupProviderAccounts routes={routes} routesError={null} selected="" onSelect={() => {}} onChanged={() => { rechecks += 1; }} />
    </QueryClientProvider>,
  );
  const recheck = () => Array.from(host.querySelectorAll("button"))
    .find((node) => /connections/.test(node.textContent ?? ""));
  try {
    await act(async () => render([path]));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    await act(async () => hold?.());
    // A fresh routes array (a step re-entry or connect) refetches accounts in the background.
    await act(async () => render([{ ...path }]));
    assert.equal(recheck()?.textContent, "Check connections again");
    assert.equal(recheck()?.disabled, false);
    await act(async () => hold?.());
    await act(async () => recheck()?.click());
    assert.equal(recheck()?.textContent, "Checking connections…");
    assert.equal(rechecks, 1);
    await act(async () => hold?.());
    assert.equal(recheck()?.textContent, "Check connections again");
  } finally {
    providersApi.list = original;
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  }
});

test("wizard discards the previous endpoint and ignores stale Add Model and readiness results", async (t) => {
  const { createRoot } = await import("react-dom/client");
  t.mock.module("../integrations/IntegrationConnections", { defaultExport: () => null });
  // The voice-cloning step mounts the app stream; happy-dom has no EventSource.
  t.mock.module("../AppEventStream", { defaultExport: () => null });
  const { default: SetupPage } = await import("./page");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const readyA = { ...path, vendor: "openai", eligibility: { eligible: true, state: "ok", reason: null } };
  const readyB = {
    ...readyA, id: 2, key: "second-api",
    connection: { ...path.connection!, provider_id: "test-b", label: "Second API", connected: true, state: "ok" },
  };
  const offlineB = { ...readyB, eligibility: path.eligibility };
  const connected = (id: string, label: string): ProviderDescriptor => ({
    ...descriptor, id, label, connection: { ...descriptor.connection, provider: id, connected: true, status: "connected" },
  });
  const endpointA = { id: 42, model_key: "model-a", model_vendor: "openai", access_vendor: "openai", access_path_key: readyA.key, eligibility: readyA.eligibility } as ModelEndpoint;
  const endpointB = { ...endpointA, id: 43, model_key: "model-b", access_path_key: readyB.key };
  const addedA = { ...endpointA, id: 44, model_key: "added-a", upstream_model_id: "added-a" };
  const createdWith: number[] = [];
  let releaseModelSave: (() => void) | undefined;
  let modelSaved = false;
  let savedModelReads = 0;
  let disconnected = false;
  let delayNext = false;
  let release: ((value: Response) => void) | undefined;
  Object.defineProperty(window, "confirm", { configurable: true, value: () => true });
  t.after(() => { Reflect.deleteProperty(window, "confirm"); });
  t.mock.method(providersApi, "list", async () => [
    connected(descriptor.id, descriptor.label),
    disconnected ? { ...descriptor, id: "test-b", label: "Second API" } : connected("test-b", "Second API"),
  ]);
  t.mock.method(providersApi, "disconnect", async () => { disconnected = true; return {}; });
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const pathname = new URL(input, "http://localhost").pathname;
    switch (pathname) {
      case "/api/chat/proxy/v1/models/catalog/access-paths":
        if (delayNext) {
          delayNext = false;
          return new Promise<Response>((resolve) => { release = resolve; });
        }
        return Response.json({ access_paths: [readyA, disconnected ? offlineB : readyB] });
      case "/api/chat/proxy/v1/models/catalog/models": return Response.json({ models: [] });
      case "/api/chat/proxy/v1/models/catalog/models/added-a": return Response.json({});
      case "/api/chat/proxy/v1/models/upstream": return Response.json({ models: [{ id: "added-a", context_length: 8192 }] });
      case `/api/chat/proxy/v1/models/catalog/endpoints/added-a/${readyA.key}`:
        assert.equal(init?.method, "PUT");
        return new Promise<Response>((resolve) => {
          releaseModelSave = () => { modelSaved = true; resolve(Response.json(addedA)); };
        });
      case "/api/chat/proxy/v1/models/catalog/endpoints":
        if (modelSaved) savedModelReads++;
        return Response.json({ endpoints: modelSaved ? [endpointA, endpointB, addedA] : [endpointA, endpointB] });
      case "/api/chat/bots": return Response.json({ data: [] });
      case "/api/chat/proxy/v1/profiles": return Response.json({ profiles: [{ entity_id: "test-admin" }] });
      case "/api/chat/proxy/v1/setup/seed": return Response.json({});
      case "/api/chat/proxy/v1/setup/first-bot":
        if (init?.method === "POST") createdWith.push(JSON.parse(String(init.body)).endpoint_id);
        return Response.json({ default_system_prompt: "Default prompt" });
      case "/api/chat/proxy/v1/setup/agent-runtime": return Response.json({ ready: true });
      default: return Response.json({}, { status: 404 });
    }
  });
  const draftKey = "bawthub-setup-first-bot";
  const draft = { accessKey: readyA.key, endpointId: endpointA.id, modelKey: "model-a", name: "Test Bot", slug: "test-bot", systemPrompt: "Keep this prompt" };
  window.localStorage.setItem("bawthub-setup-step", "3");
  window.localStorage.setItem("bawthub-setup-bot-mode", "custom");
  window.localStorage.setItem(draftKey, JSON.stringify(draft));
  const button = (text: string, container: ParentNode = host) => Array.from(container.querySelectorAll("button")).find((node) => node.textContent?.trim() === text);
  const click = async (target: HTMLButtonElement | undefined | null) => {
    assert.ok(target && !target.disabled);
    await act(async () => target.click());
  };
  const saved = () => JSON.parse(window.localStorage.getItem(draftKey) ?? "null");
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><SetupPage /></MemoryRouter></QueryClientProvider>));
    assert.equal(saved().endpointId, endpointA.id);
    await click(button("Add a model"));
    const addDialog = document.querySelector('[role="dialog"][aria-label="Add model"]');
    assert.ok(addDialog);
    await click(button("added-a", addDialog));
    await click(button("Add model", addDialog));
    assert.ok(releaseModelSave, "A's actual Add Model endpoint write is pending");
    assert.equal(addDialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.disabled, true,
      "the dialog cannot be dismissed while its save is in flight");
    await act(async () => releaseModelSave?.());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    assert.ok(savedModelReads > 0, "the save refreshes the catalog");
    assert.equal(saved().endpointId, addedA.id, "the open dialog's save selects its model");
    await click(button("Back"));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    await click(host.querySelector<HTMLButtonElement>('button[aria-label="Use for this bot: Second API"]'));
    await click(button("Continue"));
    assert.equal(saved().accessKey, readyB.key);
    assert.equal(saved().endpointId, null, "switching routes drops A's endpoint");
    assert.equal(saved().modelKey, "");
    assert.equal(saved().name, draft.name);
    assert.equal(saved().systemPrompt, draft.systemPrompt);
    assert.equal(button("Continue")?.disabled, true, "wizard cannot proceed with A's endpoint");
    assert.match(selectedModelIssue(endpointA.id, [endpointA, endpointB], [readyA, readyB], null, readyB.key) ?? "", /selected connection/);
    assert.equal(selectedModelIssue(endpointB.id, [endpointA, endpointB], [readyA, readyB], null, readyB.key), null);

    // Returning to the providers step reads routes; hold that read.
    delayNext = true;
    await click(button("Back"));
    // The remounted account list loads on its next tick.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    assert.ok(release);
    await click(host.querySelector<HTMLButtonElement>('button[aria-label="Disconnect Second API"]'));
    assert.equal(button("Continue")?.disabled, true);
    await act(async () => release?.(Response.json({ access_paths: [readyA, readyB] })));
    assert.equal(button("Continue")?.disabled, true, "the earlier read cannot restore B's readiness");
    assert.equal(host.querySelector('[aria-label="Selected: Second API"]') === null, true);
    assert.deepEqual(createdWith, []);

    disconnected = false;
    await click(button("Check connections again"));
    await click(button("Continue"));
    await click(button("Select model…"));
    const modelB = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
      .find((node) => node.textContent?.trim() === "model-b");
    await click(modelB);
    await click(button("Continue"));
    await click(button("Continue"));
    // Voice reports off (404), so Access continues straight to Finalize.
    const steps = Array.from(host.querySelectorAll('[aria-label="Wizard steps"] li')).map((node) => node.textContent?.trim());
    assert.equal(steps.some((text) => text?.endsWith("Voices")), false, "an install without voice skips the voices step");
    assert.match(host.textContent ?? "", /Step 6 of 6/);
    await click(button("Finish setup"));
    assert.deepEqual(createdWith, [endpointB.id], "only B's explicitly selected endpoint is submitted");
  } finally {
    release?.(Response.json({ access_paths: [] }));
    await act(async () => root.unmount());
    client.clear();
    window.localStorage.clear();
    host.remove();
  }
});
