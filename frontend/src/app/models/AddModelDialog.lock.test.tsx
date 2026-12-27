import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { toolsApi } from "@/app/tools/api";
import { providersApi } from "@/app/providers/useProviders";

const window = new Window({ url: "http://localhost/tools/settings/models" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window }, document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator }, HTMLElement: { configurable: true, value: window.HTMLElement },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
const path = (key: string, auth: string) => ({ id: key.length, key, vendor: "anthropic", protocol: "anthropic-messages" as const, base_url: null,
  auth_mechanism: auth, engine_kind: null, billing_mode: auth === "oauth" ? "subscription" as const : "metered" as const, system_prompt_overrides: {} });

test("a lane's Add model is locked to that account and offers only models it doesn't have yet (TASK-3709)", async t => {
  t.mock.method(toolsApi, "getModelAccessPaths", async () => ({ access_paths: [path("sample-api", "api-key"), path("sample-oauth", "oauth")] }));
  t.mock.method(toolsApi, "getCatalogModels", async () => ({ models: [] }));
  t.mock.method(toolsApi, "getModelEndpoints", async () => ({ endpoints: [
    { id: 1, access_path_key: "sample-oauth", upstream_model_id: "model-a", model_key: "model-a" },
    { id: 2, access_path_key: "sample-api", upstream_model_id: "model-b", model_key: "model-b" },
  ] as never }));
  t.mock.method(providersApi, "list", async () => []);
  const requested: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown) => {
    requested.push(String(url));
    return new Response(JSON.stringify({ models: [{ id: "model-a" }, { id: "model-b" }, { id: "model-c" }] }), { status: 200, headers: { "content-type": "application/json" } });
  });
  const { AddModelDialog } = await import("./AddModelDialog");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<AddModelDialog open onClose={() => {}} suggestedProvider="anthropic" suggestedAccessKey="sample-oauth" lockAccess />));
    await settle(); await settle(); await settle();
    const dialog = document.querySelector('[role="dialog"]')!;
    const text = dialog.textContent!;
    assert.doesNotMatch(text, /1 · Provider|Connection/, "no provider or connection step to repeat");
    assert.match(text, /Anthropic · /);
    assert.match(text, /Subscription/);
    const offered = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")).map(b => b.textContent);
    assert.deepEqual(offered, ["Model Bmodel-b", "Model Cmodel-c"], "model-a is already on this account; model-b is only on another");
    assert.match(text, /2 models · 1 already added/);
    assert.equal(requested.length, 1);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
