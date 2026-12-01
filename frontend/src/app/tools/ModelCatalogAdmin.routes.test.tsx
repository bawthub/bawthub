import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { ApiError, toolsApi, type CatalogModel, type ModelEndpoint } from "./api";
import { providersApi, providerDisconnectMessage } from "@/app/providers/useProviders";
import { useNotificationStore } from "@/app/notifications/useNotificationStore";

const window = Object.assign(new Window({ url: "http://localhost/tools/settings/models" }), {
  confirm: (message?: string): boolean => { void message; return false; },
});
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator }, HTMLElement: { configurable: true, value: window.HTMLElement },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const model: CatalogModel = { id: 1, key: "test-model", vendor: "anthropic", display_name: "Test model",
  description: null, default_context_window: 100000, default_tool_support: null };
const route: ModelEndpoint = { id: 101, model_id: 1, access_path_id: 1, model_key: model.key,
  model_vendor: model.vendor, display_name: model.display_name, access_path_key: "test-api", access_vendor: "anthropic",
  protocol: "anthropic-messages", base_url: null, auth_mechanism: "api-key", engine_kind: null, upstream_model_id: null,
  serving_config: {}, context_window_override: null, tool_support_override: null, pricing: null, legacy_type: null };
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });

test("provider model row removes only its route after confirmation, preserving the model", async t => {
  useNotificationStore.setState({ notifications: [], history: [] });
  let routes = [route, { ...route, id: 102, access_path_id: 2, access_path_key: "test-subscription", auth_mechanism: "oauth" }];
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline test: unexpected request"); });
  t.mock.method(toolsApi, "getCatalogModels", async () => ({ models: [model] }));
  t.mock.method(toolsApi, "getModelAccessPaths", async () => ({ access_paths: [
    { id: 1, key: "test-api", vendor: "anthropic", protocol: "anthropic-messages", base_url: null,
      auth_mechanism: "api-key", engine_kind: null, system_prompt_overrides: {} },
    { id: 2, key: "test-subscription", vendor: "anthropic", protocol: "anthropic-messages", base_url: null,
      auth_mechanism: "oauth", engine_kind: null, system_prompt_overrides: {} },
  ] }));
  t.mock.method(toolsApi, "getModelEndpoints", async () => ({ endpoints: routes }));
  t.mock.method(toolsApi, "getAllBotProfiles", async () => ({ profiles: [] }));
  t.mock.method(providersApi, "list", async () => []);
  const remove = t.mock.method(toolsApi, "deleteModelEndpoint", async (id: number) => { routes = routes.filter(r => r.id !== id); return {}; });
  const deleteModel = t.mock.method(toolsApi, "deleteCatalogModel", async () => { throw new Error("model must be retained"); });
  let allowed = false;
  const confirm = t.mock.method(window, "confirm", () => allowed);
  window.localStorage.setItem("bawthub.models.providerExpansion", JSON.stringify({ anthropic: true }));
  const { default: ModelCatalogAdmin } = await import("./ModelCatalogAdmin");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const button = () => host.querySelector<HTMLButtonElement>('button[aria-label^="Remove "][aria-label$=" route for Test model"]');
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><ModelCatalogAdmin /></MemoryRouter></QueryClientProvider>));
    await settle(); await settle();
    assert.ok(button(), "route removal is visible without opening System configuration");
    await act(async () => button()!.click());
    assert.equal(remove.mock.callCount(), 0, "cancel performs no deletion");
    assert.match(String(confirm.mock.calls[0].arguments[0]), /model definition is kept/);
    allowed = true;
    await act(async () => button()!.click()); await settle(); await settle();
    assert.deepEqual(remove.mock.calls.map(c => c.arguments), [[101]]);
    assert.equal(useNotificationStore.getState().notifications.length, 1, "one action produces one shared toast");
    assert.equal(useNotificationStore.getState().notifications[0].tone, "success");
    assert.match(useNotificationStore.getState().notifications[0].message, /deleted/);
    assert.deepEqual(routes.map(r => r.id), [102], "other provider route survives");
    assert.ok(button(), "remaining route is independently removable");
    await act(async () => button()!.click()); await settle(); await settle();
    assert.deepEqual(remove.mock.calls.map(c => c.arguments), [[101], [102]]);
    assert.equal(deleteModel.mock.callCount(), 0);
    assert.ok(button() === null);
    assert.match(host.textContent!, /Test model/);
    assert.ok(host.querySelector('[aria-label="Set up Test model"]'));
  } finally { await act(async () => root.unmount()); client.clear(); host.remove(); window.localStorage.clear(); }
});

test("model editor validation stays inline while save outcomes go to shared notifications", async t => {
  useNotificationStore.setState({ notifications: [], history: [] });
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline test: unexpected request"); });
  t.mock.method(toolsApi, "getCatalogModels", async () => ({ models: [model] }));
  t.mock.method(toolsApi, "getModelAccessPaths", async () => ({ access_paths: [{
    id: 1, key: "test-api", vendor: "anthropic", protocol: "anthropic-messages",
    base_url: null, auth_mechanism: "api-key", engine_kind: null,
  }] }));
  t.mock.method(toolsApi, "getModelEndpoints", async () => ({ endpoints: [route] }));
  t.mock.method(toolsApi, "putModelEndpoint", async () => route);
  t.mock.method(toolsApi, "getAllBotProfiles", async () => ({ profiles: [] }));
  t.mock.method(providersApi, "list", async () => []);
  let fail = true;
  let serverFailure = false;
  const save = t.mock.method(toolsApi, "putCatalogModel", async () => {
    if (serverFailure) throw new ApiError("Global server error", 503, "Global server error");
    if (fail) throw new Error("Fixture save refused");
    return model;
  });
  window.localStorage.setItem("bawthub.models.providerExpansion", JSON.stringify({ anthropic: true }));
  const { default: ModelCatalogAdmin } = await import("./ModelCatalogAdmin");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const dialog = () => document.querySelector('[role="dialog"]')!;
  const saveButton = () => Array.from(dialog().querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent === "Save changes")!;
  const input = () => Array.from(dialog().querySelectorAll("label")).find(l => l.textContent?.includes("Context window"))!.querySelector("input")!;
  const fill = async (value: string) => act(async () => {
    const element = input();
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><ModelCatalogAdmin /></MemoryRouter></QueryClientProvider>));
    await settle(); await settle();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Edit Test model"]')!.click());
    await fill("-1");
    await act(async () => saveButton().click()); await settle();
    assert.match(dialog().textContent!, /Context window must be a positive whole number/);
    assert.equal(useNotificationStore.getState().notifications.length, 0, "validation is not a toast");
    assert.equal(save.mock.callCount(), 0);
    await fill("100000");
    await act(async () => saveButton().click()); await settle();
    assert.deepEqual(useNotificationStore.getState().notifications.map(n => [n.tone, n.message]), [["error", "Fixture save refused"]]);
    assert.doesNotMatch(dialog().textContent!, /Fixture save refused/);
    serverFailure = true;
    await act(async () => saveButton().click()); await settle();
    assert.equal(useNotificationStore.getState().notifications.length, 1, "global 5xx feedback is not duplicated locally");
    serverFailure = false;
    fail = false;
    await act(async () => saveButton().click()); await settle();
    assert.equal(useNotificationStore.getState().notifications.at(-1)?.message, "Model settings saved.");
    assert.ok(document.querySelector('[role="dialog"]') === null, "successful save closes editor");
  } finally {
    await act(async () => root.unmount()); client.clear(); host.remove(); window.localStorage.clear();
    useNotificationStore.setState({ notifications: [], history: [] });
  }
});

test("disconnect explains retained routes only for model accounts", () => {
  assert.match(providerDisconnectMessage({ label: "Anthropic API" }), /routes are kept but hidden.*Reconnect/);
  assert.doesNotMatch(providerDisconnectMessage({ label: "GitHub", category: "git" }), /routes/);
});
