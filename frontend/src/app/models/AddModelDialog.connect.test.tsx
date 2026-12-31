import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { toolsApi } from "@/app/tools/api";
import { providersApi } from "@/app/providers/useProviders";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";

const window = new Window({ url: "http://localhost/settings/models" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator }, HTMLElement: { configurable: true, value: window.HTMLElement },
  localStorage: { configurable: true, value: window.localStorage }, sessionStorage: { configurable: true, value: window.sessionStorage },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
const REASON = "OpenRouter is not connected. Connect it in Settings › Models or pick a connected route.";
const path = (key: string, connected: boolean, vendor = "openrouter") => ({ id: key.length, key, vendor, protocol: "chat-completions" as const, base_url: null,
  auth_mechanism: "api-key", engine_kind: null, billing_mode: "metered" as const, system_prompt_overrides: {},
  eligibility: { eligible: connected, state: connected ? "ok" : "unconfigured", reason: connected ? null : REASON } });

async function open(t: test.TestContext, start: { provider: string; accessKey?: string }, connectedAtFirst: boolean, more: object[] = []) {
  const server = { connected: connectedAtFirst, savedKey: "" };
  const account = (id: string, label: string, connected: boolean) => ({ id, label, auth_methods: ["api_key" as const],
    connection: { provider: id, status: connected ? "connected" as const : "disconnected" as const, auth_method: null, account: null, meta: {}, connected, connected_at: null, updated_at: null } });
  t.mock.method(toolsApi, "getModelAccessPaths", async () => ({ access_paths: [path("openrouter-chat", server.connected), path("sample-server", false, "custom"), ...more] }) as never);
  t.mock.method(toolsApi, "putCatalogModel", async () => ({}) as never);
  t.mock.method(toolsApi, "putModelEndpoint", async () => ({ id: 7 }) as never);
  useNotificationStore.setState({ notifications: [], history: [] });
  let chose = 0;
  t.mock.method(toolsApi, "getCatalogModels", async () => ({ models: [] }));
  t.mock.method(toolsApi, "getModelEndpoints", async () => ({ endpoints: [] }));
  t.mock.method(providersApi, "list", async () => [account("moonshot", "Moonshot", false), account("openrouter", "OpenRouter", server.connected)]);
  t.mock.method(providersApi, "setApiKey", async (_id: string, key: string) => { server.savedKey = key; server.connected = true; return {}; });
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ models: [{ id: "sample/model-a" }], isAdmin: true }), { status: 200, headers: { "content-type": "application/json" } }));
  const { AddLibraryModelDialog } = await import("./AddLibraryModelDialog");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => root.render(<QueryClientProvider client={client}><AddLibraryModelDialog start={{ kind: "chat", ...start }} onClose={() => {}} onChooseBots={() => { chose += 1; }} /></QueryClientProvider>));
  await settle(); await settle();
  const button = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(b => b.textContent === label);
  const press = async (label: string) => {
    const target = button(label);
    assert.ok(target, `a "${label}" button`);
    await act(async () => target.click());
    await settle(); await settle();
  };
  /** The model's own row, by its id. */
  const model = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(b => b.textContent!.includes("sample/model-a"));
  const type = async (value: string) => {
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input[data-secret-field]');
    assert.ok(input, "a field for the key");
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
      input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    });
  };
  return { server, chose: () => chose, notices: () => useNotificationStore.getState().notifications, button, press, model, type, text: () => document.querySelector('[role="dialog"]')!.textContent!,
    close: async () => { await act(async () => root.unmount()); client.clear(); host.remove(); } };
}

for (const start of [{ provider: "openrouter" }, { provider: "openrouter", accessKey: "openrouter-chat" }]) {
  test(`Add model from the library connects a provider with no key (${start.accessKey ? "one account" : "any account"})`, async t => {
    const ui = await open(t, start, false);
    try {
      // An account that isn't connected is never picked for you.
      if (!start.accessKey) {
        await act(async () => document.querySelector<HTMLElement>('[role="radiogroup"][aria-label$=" connection"] [role="radio"]')!.click());
        await settle();
      }
      assert.ok(ui.model(), "the provider's model");
      await act(async () => ui.model()!.click());
      await settle();
      const draft = Array.from(document.querySelectorAll<HTMLInputElement>('[role="dialog"] input')).map(input => input.value);
      assert.ok(draft.some(Boolean), "picking a model fills its details");
      await ui.press("Connect or fix a connection");
      assert.doesNotMatch(ui.text(), /Moonshotnot connected/, "only the chosen provider's accounts");
      const heading = () => document.querySelector('[role="dialog"] h3')!.textContent;
      assert.equal(heading(), "Connect OpenRouter", "nothing to fix on a first connection (TASK-4645)");
      assert.match(ui.text(), /Finish setup below, then press “Check connection again”\./);
      await ui.press("Connect");
      await ui.type("sample-key");
      await ui.press("Save");
      assert.equal(ui.server.savedKey, "sample-key");
      assert.equal(heading(), "Connect OpenRouter", "the heading stays once the key is saved");
      await ui.press("Check connection again");
      assert.doesNotMatch(ui.text(), /until it's fixed|not ready/i);
      assert.deepEqual(Array.from(document.querySelectorAll<HTMLInputElement>('[role="dialog"] input')).map(input => input.value), draft, "the picked model is kept");
      assert.equal(ui.button("Add model")?.disabled, false);
      await ui.press("Add model");
      const [notice] = ui.notices();
      assert.deepEqual([notice.tone, notice.message, notice.action?.label], ["success", "Model A added.", "Choose who uses it"]);
      notice.action!.onClick!();
      assert.equal(ui.chose(), 1);
    } finally { await ui.close(); }
  });
}

test("an account that is ready and already chosen has nothing to connect", async t => {
  const ui = await open(t, { provider: "openrouter", accessKey: "openrouter-chat" }, true);
  try { assert.ok(!ui.button("Connect or fix a connection")); } finally { await ui.close(); }
});

test("a provider with no accounts of its own still lists every account", async t => {
  const ui = await open(t, { provider: "custom" }, false);
  try {
    await ui.press("Connect or fix a connection");
    assert.match(ui.text(), /Moonshotnot connected/);
    assert.match(ui.text(), /OpenRouternot connected/);
  } finally { await ui.close(); }
});

test("a model added on an account that isn't connected says to connect it, with no button (TASK-4645)", async t => {
  const ui = await open(t, { provider: "openrouter", accessKey: "openrouter-chat" }, false);
  try {
    await act(async () => ui.model()!.click());
    await settle();
    await ui.press("Add model");
    const [notice] = ui.notices();
    assert.deepEqual([notice.tone, notice.message, notice.action], ["warning", "Model A added. Connect to OpenRouter to use it.", undefined]);
  } finally { await ui.close(); }
});

test("a connection that stopped working is still one to fix", async t => {
  const ui = await open(t, { provider: "openrouter" }, true);
  try {
    await ui.press("Connect or fix a connection");
    assert.equal(document.querySelector('[role="dialog"] h3')!.textContent, "Fix your connection");
  } finally { await ui.close(); }
});

test("cards on one account lead with their use, and named accounts keep their name in the title (TASK-4645)", async t => {
  const card = (key: string, protocol: string, auth_mechanism: string, label: string) => ({ ...path(key, true, "anthropic"), protocol, auth_mechanism, connection: { label } });
  const ui = await open(t, { provider: "anthropic" }, true, [
    card("sample-messages", "anthropic-messages", "api-key", "Sample"), card("sample-chat", "chat-completions", "api-key", "Sample"),
    card("sample-oauth", "anthropic-messages", "oauth", "Claude"), card("sample-oauth-2", "anthropic-messages", "oauth", "Claude account 2"),
  ]);
  try {
    const cards = Array.from(document.querySelectorAll('[role="radiogroup"][aria-label$=" connection"] [role="radio"]'));
    assert.deepEqual(cards.map(({ children: [title, , kind] }) => [title.textContent, kind.textContent]), [
      ["Best for Claude agents", "Sample · API key"], ["Best for chat bots", "Sample · API key"],
      ["Claude agents · Claude", "Subscription sign-in"], ["Claude agents · Claude account 2", "Subscription sign-in"],
    ]);
  } finally { await ui.close(); }
});
