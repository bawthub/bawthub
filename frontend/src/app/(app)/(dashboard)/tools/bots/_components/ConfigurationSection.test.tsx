import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { toolsApi, type ModelEndpoint, type ModelHarness } from "@/app/tools/api";
import { modelEndpointsQueryKey } from "@/lib/ui/useModelEndpoints";
import { blankBotDraft } from "../_lib/createDraft";
import { profilePayload } from "../_lib/botPayload";
import type { BotEditorForm } from "../_lib/types";
import { ConfigurationSection } from "./ConfigurationSection";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

function endpoint(id: number, overrides: Partial<ModelEndpoint> = {}): ModelEndpoint {
  return {
    id, model_id: 1, access_path_id: id, model_key: "fixture-model",
    model_vendor: "fixture-vendor", display_name: "Fixture model",
    access_path_key: `fixture-route-${id}`, access_vendor: "fixture-vendor",
    protocol: "chat-completions", base_url: null, auth_mechanism: "api-key",
    engine_kind: null, upstream_model_id: null, serving_config: {},
    context_window_override: null, tool_support_override: null, pricing: null,
    legacy_type: null, eligibility: { eligible: true, state: "ok", reason: null },
    harness: "chat", ...overrides,
  };
}

const oldEndpoint = endpoint(11);
const proxyEndpoint = endpoint(22, { harness: "claude-proxy" });
const harnesses: ModelHarness[] = [
  { key: "chat", protocol: "chat-completions", proxies: false },
  { key: "claude-code", protocol: "anthropic-messages", proxies: false },
  { key: "claude-proxy", protocol: "anthropic-messages", proxies: true },
  { key: "codex", protocol: "responses", proxies: false },
];
const ignoreVisibleEndpoints = () => {};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function mount(t: TestContext, lookup: typeof toolsApi.getModelEndpoints) {
  // Fail closed: no component in this tree may escape the offline API fixtures.
  const network = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Unexpected network request in offline component test");
  });
  const requests = t.mock.method(toolsApi, "getModelEndpoints", lookup);
  t.mock.method(toolsApi, "getModelHarnesses", async () => ({ harnesses }));
  const query = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } },
  });
  query.setQueryData(modelEndpointsQueryKey({ kind: "chat" }), [oldEndpoint]);
  query.setQueryData(["model-catalog", "harnesses"], { harnesses });
  // TASK-2836: the fallback picker's own (harness-scoped) list.
  query.setQueryData(["model-catalog", "endpoints", "harness", "claude-code"], []);
  let current!: BotEditorForm;
  function Editor() {
    const [form, setForm] = useState<BotEditorForm | null>({
      ...blankBotDraft(), name: "fixture-bot", system_prompt: "Fixture prompt",
      endpoint_id: oldEndpoint.id, default_model: oldEndpoint.model_key, harness: "chat",
      agent_session_key: "fixture-session", agent_timeout: "45", agent_effort: "low",
      agent_max_turns: "3", agent_subagent_model: "fixture-subagent",
    });
    assert.ok(form);
    current = form;
    return <ConfigurationSection form={form} setForm={setForm}
      onVisibleEndpointsChange={ignoreVisibleEndpoints} subagentModels={[]} routeEndpoints={[]}
      voiceSelectOptions={[{ value: "", label: "None" }, { value: "fixture-voice", label: "Fixture voice" }]}
      globalPromptCacheTtl={null} allowCatalogMutation={false} />;
  }
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<MemoryRouter><QueryClientProvider client={query}><Editor /></QueryClientProvider></MemoryRouter>));
  return {
    host, query, requests,
    get form() { return current; },
    async cleanup() {
      await act(async () => root.unmount());
      query.clear();
      host.remove();
      assert.equal(network.mock.callCount(), 0, "All requests must stay inside mocked toolsApi");
    },
  };
}

async function choose(host: HTMLElement, label: string, option: string) {
  const field = [...host.querySelectorAll("label")].find((node) => node.firstElementChild?.textContent === label);
  const trigger = field?.querySelector<HTMLButtonElement>('button[role="combobox"]');
  assert.ok(trigger, `Missing ${label} control`);
  await act(async () => trigger.click());
  const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((node) => node.textContent === option);
  assert.ok(row, `Missing ${option} option`);
  await act(async () => row.click());
}

function status(host: HTMLElement) {
  return host.querySelector('[role="status"]')?.textContent ?? "";
}

function assertCannotSave(form: BotEditorForm) {
  assert.equal(form.endpoint_id, null);
  assert.equal(form.default_model, "");
  assert.throws(() => profilePayload(form, null, null, null), /compatible model/i);
}

test("TASK-1769: runtime switch clears the old endpoint, then remaps a unique model with the server harness", async (t) => {
  const pending = deferred<{ endpoints: ModelEndpoint[] }>();
  const ui = await mount(t, async (filters) => {
    assert.deepEqual(filters, { agentBackend: "claude-code" });
    return pending.promise;
  });
  try {
    await choose(ui.host, "Runtime", "Claude Code");
    assert.equal(ui.form.agent_backend, "claude-code");
    assert.equal(ui.form.harness, "claude-code");
    assertCannotSave(ui.form);
    assert.match(status(ui.host), /Checking compatible model routes/);
    for (const key of ["agent_session_key", "agent_timeout", "agent_effort", "agent_max_turns", "agent_subagent_model"] as const) {
      assert.equal(ui.form[key], "", `${key} belongs to the previous runtime`);
    }
    const refused = endpoint(23, {
      harness: "claude-code", eligibility: { eligible: false, state: "broken", reason: "Fixture route unavailable" },
    });
    await act(async () => pending.resolve({ endpoints: [proxyEndpoint, refused] }));
    assert.equal(ui.form.endpoint_id, proxyEndpoint.id);
    assert.equal(ui.form.default_model, "fixture-model");
    assert.equal(ui.form.harness, "claude-proxy", "Use the server's route harness, not the runtime name");
    assert.equal(profilePayload(ui.form, null, null, null).harness, "claude-proxy");
    assert.match(status(ui.host), /Choose a compatible model route before saving/);
    assert.match(ui.host.querySelector('button[aria-haspopup="dialog"]')?.textContent ?? "", /Fixture model/);
    assert.equal(ui.requests.mock.callCount(), 1);
  } finally { await ui.cleanup(); }
});

for (const [scenario, choices] of [
  ["no compatible routes", []],
  ["ambiguous same-model routes", [proxyEndpoint, endpoint(23, { harness: "claude-code" })]],
] as const) {
  test(`TASK-1769: ${scenario} requires an explicit model choice and refuses saving`, async (t) => {
    const ui = await mount(t, async (filters) => {
      assert.deepEqual(filters, { agentBackend: "claude-code" });
      return { endpoints: [...choices] };
    });
    try {
      await choose(ui.host, "Runtime", "Claude Code");
      assertCannotSave(ui.form);
      assert.match(status(ui.host), /Choose a compatible model for Claude Code before saving/);
      assert.match(ui.host.querySelector('button[aria-haspopup="dialog"]')?.textContent ?? "", /Select model/);
    } finally { await ui.cleanup(); }
  });
}

test("TASK-1769: failed compatibility lookup leaves a visible error and cannot serialize a save", async (t) => {
  const pending = deferred<{ endpoints: ModelEndpoint[] }>();
  const ui = await mount(t, async () => pending.promise);
  try {
    await choose(ui.host, "Runtime", "Claude Code");
    assertCannotSave(ui.form);
    await act(async () => pending.reject(new Error("Fixture catalog unavailable")));
    assertCannotSave(ui.form);
    assert.match(status(ui.host), /Couldn't check compatible routes.*Choose a model before saving/);
    await choose(ui.host, "Default Voice", "Fixture voice");
    assert.match(status(ui.host), /Couldn't check compatible routes/);
    assertCannotSave(ui.form);
  } finally { await ui.cleanup(); }
});

test("TASK-1769: a late lookup cannot replace a newer runtime selection", async (t) => {
  const pending = deferred<{ endpoints: ModelEndpoint[] }>();
  const codexEndpoint = endpoint(33, { harness: "codex" });
  const ui = await mount(t, async (filters) => {
    if (filters?.agentBackend === "claude-code") return pending.promise;
    assert.deepEqual(filters, { agentBackend: "codex" });
    return { endpoints: [codexEndpoint] };
  });
  try {
    await choose(ui.host, "Runtime", "Claude Code");
    await choose(ui.host, "Runtime", "Codex");
    // The intervening unresolved runtime has no selected model to remap.
    assert.equal(ui.form.agent_backend, "codex");
    assertCannotSave(ui.form);
    const newer = ui.form;
    const newerStatus = status(ui.host);
    await act(async () => pending.resolve({ endpoints: [proxyEndpoint] }));
    assert.equal(ui.form, newer);
    assert.equal(status(ui.host), newerStatus);
    assert.equal(ui.form.harness, "codex");
  } finally { await ui.cleanup(); }
});

test("TASK-1769: a late lookup conservatively preserves any newer form edit", async (t) => {
  const pending = deferred<{ endpoints: ModelEndpoint[] }>();
  const ui = await mount(t, async () => pending.promise);
  try {
    await choose(ui.host, "Runtime", "Claude Code");
    await choose(ui.host, "Default Voice", "Fixture voice");
    const newer = ui.form;
    await act(async () => pending.resolve({ endpoints: [proxyEndpoint] }));
    assert.equal(ui.form, newer, "A stale callback must not replace the newer form object");
    assert.equal(ui.form.default_voice, "fixture-voice");
    assert.match(status(ui.host), /Choose a compatible model route before saving/);
    assertCannotSave(ui.form);
  } finally { await ui.cleanup(); }
});

test("TASK-3471: switching an agent to Chat turns its tools on; agent runtimes leave them alone", async (t) => {
  const ui = await mount(t, async (filters) => ({
    endpoints: filters?.harness === "chat" ? [oldEndpoint] : [proxyEndpoint],
  }));
  try {
    assert.equal(ui.form.uses_tools, false);
    await choose(ui.host, "Runtime", "Claude Code");
    assert.equal(ui.form.uses_tools, false, "Agent runtimes bring their own tools");
    await choose(ui.host, "Runtime", "Chat");
    assert.equal(ui.form.agent_backend, "default");
    assert.equal(ui.form.uses_tools, true, "A former agent on Chat needs llm-bawt's tools");
    assert.equal(profilePayload(ui.form, null, null, null).uses_tools, true);
  } finally { await ui.cleanup(); }
});
