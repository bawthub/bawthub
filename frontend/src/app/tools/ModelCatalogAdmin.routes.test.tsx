import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { ApiError } from "@/lib/apiClient";
import { toolsApi, type CatalogModel, type ModelEndpoint } from "./api";
import { providersApi, providerDisconnectEffect } from "@/app/providers/useProviders";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";

const window = new Window({ url: "http://localhost/tools/settings/models" });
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
  window.localStorage.setItem("bawthub.models.providerExpansion", JSON.stringify({ anthropic: true }));
  const { default: ModelCatalogAdmin } = await import("./ModelCatalogAdmin");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  // TASK-3709: each account is a lane; a model's options remove it from that lane only.
  const manage = () => host.querySelector<HTMLButtonElement>('button[aria-label^="Manage Test model on "]');
  const button = () => document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label^="Remove "][aria-label$=" route for Test model"]');
  const closeDialog = () => document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]');
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><ModelCatalogAdmin /></MemoryRouter></QueryClientProvider>));
    await settle(); await settle();
    assert.deepEqual(Array.from(host.querySelectorAll('section[aria-label$=" models"] h3')).map(h => h.textContent), ["API key", "Subscription"], "one lane per account");
    assert.equal(host.querySelectorAll('button[aria-label^="Manage Test model on "]').length, 2, "the model shows inside each account it is on");
    await act(async () => manage()!.click());
    assert.equal(button()?.getAttribute("aria-label"), "Remove API key route for Test model");
    await act(async () => closeDialog()!.click());
    assert.equal(remove.mock.callCount(), 0, "closing the options performs no deletion");
    assert.ok(button() === null);
    await act(async () => manage()!.click());
    await act(async () => button()!.click()); await settle(); await settle();
    // No ConfirmHost is mounted, so a second question would have failed: the options dialog is the confirmation.
    assert.deepEqual(remove.mock.calls.map(c => c.arguments), [[101]]);
    assert.equal(useNotificationStore.getState().notifications.length, 1, "one action produces one shared toast");
    assert.equal(useNotificationStore.getState().notifications[0].tone, "success");
    assert.match(useNotificationStore.getState().notifications[0].message, /Test model removed from API key/);
    assert.ok(button() === null, "a successful removal closes the options");
    assert.deepEqual(routes.map(r => r.id), [102], "other provider route survives");
    await act(async () => manage()!.click());
    assert.ok(button(), "remaining route is independently removable");
    await act(async () => button()!.click()); await settle(); await settle();
    assert.deepEqual(remove.mock.calls.map(c => c.arguments), [[101], [102]]);
    assert.equal(deleteModel.mock.callCount(), 0);
    assert.ok(manage() === null);
    assert.match(host.textContent!, /Add or set up a provider/, "a provider with no models on an account moves to the setup section");
    assert.match(host.textContent!, /Not on an account yet[\s\S]*Test model/);
    assert.ok(host.querySelector('[aria-label="Set up Test model"]'));
  } finally { await act(async () => root.unmount()); client.clear(); host.remove(); window.localStorage.clear(); }
});

test("a model can't be removed from an account while bots run on it there", async t => {
  useNotificationStore.setState({ notifications: [], history: [] });
  const routes = [route, { ...route, id: 102, access_path_id: 2, access_path_key: "test-subscription", auth_mechanism: "oauth" }];
  t.mock.method(globalThis, "fetch", async () => { throw new Error("offline test: unexpected request"); });
  t.mock.method(toolsApi, "getCatalogModels", async () => ({ models: [model] }));
  t.mock.method(toolsApi, "getModelAccessPaths", async () => ({ access_paths: [
    { id: 1, key: "test-api", vendor: "anthropic", protocol: "anthropic-messages", base_url: null, auth_mechanism: "api-key", engine_kind: null, system_prompt_overrides: {} },
    { id: 2, key: "test-subscription", vendor: "anthropic", protocol: "anthropic-messages", base_url: null, auth_mechanism: "oauth", engine_kind: null, system_prompt_overrides: {} },
    { id: 3, key: "test-zz-unused", vendor: "anthropic", protocol: "chat-completions", base_url: null, auth_mechanism: "api-key", engine_kind: null, system_prompt_overrides: {} },
  ] }));
  t.mock.method(toolsApi, "getModelEndpoints", async () => ({ endpoints: routes }));
  t.mock.method(toolsApi, "getAllBotProfiles", async () => ({ profiles: [{ slug: "sample-bot", name: "Sample", endpoint_id: 102, tags: [] }] }));
  t.mock.method(providersApi, "list", async () => []);
  const remove = t.mock.method(toolsApi, "deleteModelEndpoint", async () => ({}));
  const { default: ModelCatalogAdmin } = await import("./ModelCatalogAdmin");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><ModelCatalogAdmin /></MemoryRouter></QueryClientProvider>));
    await settle(); await settle();
    const lane = host.querySelector('section[aria-label="Subscription models"]')!;
    assert.equal(lane.querySelector("header p")!.textContent, "1 bot", "a lane named for its kind doesn't repeat it");
    assert.ok(lane.querySelector('button[aria-label="Move Sample to another model"]'), "the bot sits under the account it runs on");
    assert.ok(host.querySelector('button[aria-label="Add model to Subscription"]'), "each lane has its own Add model");
    assert.ok(host.querySelector('button[aria-label^="Add model to API key · "]'), "an account with no models is a quick add, not an empty lane");
    await act(async () => lane.querySelector<HTMLButtonElement>('button[aria-label="Manage Test model on Subscription"]')!.click());
    const removeButton = document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Remove Subscription route for Test model"]')!;
    assert.equal(removeButton.disabled, true);
    assert.match(document.querySelector('[role="dialog"]')!.textContent!, /Move this bot \(Sample\) before removing the model/);
    await act(async () => removeButton.click());
    assert.equal(remove.mock.callCount(), 0);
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
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="Manage Test model on "]')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] [aria-label="Edit Test model"]')!.click());
    assert.equal(document.querySelectorAll('[role="dialog"]').length, 1, "the options close as the editor opens");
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
  assert.match(providerDisconnectEffect({}), /routes are kept but hidden.*Reconnect/);
  assert.doesNotMatch(providerDisconnectEffect({ category: "git" }), /routes/);
});

test("someone who can't change models sees what runs where, with nothing to change", async t => {
  const access = { id: 1, key: "test-api", vendor: "anthropic", protocol: "anthropic-messages", base_url: null, auth_mechanism: "api-key", engine_kind: null, system_prompt_overrides: {} };
  const media = { id: 5, kind: "image", provider: "openai", model_id: "sample-image", display_name: "Sample Image", image_input: true, price_usd: null, seconds: null, shutdown_date: "2020-01-01", gone: false };
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    if (String(input).endsWith("/api/media/models")) return Response.json({ models: [media], defaults: { image: 5, video: null } });
    throw new Error("offline test: unexpected request");
  });
  t.mock.method(toolsApi, "getCatalogModels", async () => ({ models: [model, { ...model, id: 2, key: "loose-model", display_name: "Loose model" }] }));
  t.mock.method(toolsApi, "getModelAccessPaths", async () => ({ access_paths: [access, { ...access, id: 2, key: "test-unused" }, { ...access, id: 3, key: "test-other", vendor: "openai" }] }));
  t.mock.method(toolsApi, "getModelEndpoints", async () => ({ endpoints: [route] }));
  t.mock.method(toolsApi, "getAllBotProfiles", async () => ({ profiles: [{ slug: "sample-bot", name: "Sample", endpoint_id: 101, tags: [] }] }));
  t.mock.method(providersApi, "list", async () => []);
  window.localStorage.setItem("bawthub.models.providerExpansion", JSON.stringify({ anthropic: true }));
  const { default: ModelCatalogAdmin } = await import("./ModelCatalogAdmin");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const show = async (canManage: boolean) => {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><ModelCatalogAdmin canManage={canManage} /></MemoryRouter></QueryClientProvider>));
    await settle(); await settle();
  };
  const buttons = () => [...host.querySelectorAll("button")].map(button => button.getAttribute("aria-label") ?? button.textContent ?? "");
  try {
    await show(false);
    assert.ok(host.querySelector('section[aria-label$=" models"]'), "the provider is open");
    assert.deepEqual(buttons().filter(name => !/Anthropic|Retry/.test(name)), [], "only opening a provider and retrying are left");
    for (const text of [/Sample/, /Test model/, /Loose model/, /Background jobs|background jobs/, /Sample Image/, /an admin needs to pick another/]) assert.match(host.textContent!, text);
    assert.doesNotMatch(host.textContent!, /Drag a bot|hold and drag|Add or set up a provider|System configuration|Add a provider/);
    assert.ok(host.querySelector('[aria-roledescription="draggable"]') === null);
    assert.ok(host.querySelector("a") === null);
    await show(true);
    for (const name of [/^Move Sample/, /^Add model to/, /^Manage Test model/, /^Manage Sample Image/, /^Set up Loose model/, /^Change the default model for pictures/, /Provider setup/]) {
      assert.ok(buttons().some(label => name.test(label)), `an admin keeps ${name}`);
    }
    assert.match(host.textContent!, /Drag a bot[\s\S]*System configuration/);
  } finally { await act(async () => root.unmount()); client.clear(); host.remove(); window.localStorage.clear(); }
});
