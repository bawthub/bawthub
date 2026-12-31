import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { toolsApi, type ModelEndpoint, type ModelHarness } from "@/app/tools/api";
import { modelEndpointsQueryKey } from "@/app/models/useModelEndpoints";
import { GLOBAL_SETTINGS, runtimeSettingsKey } from "@/app/tools/runtimeSettings";
import { blankBotDraft } from "../_lib/createDraft";
import { profilePayload } from "../_lib/botPayload";
import type { RuntimeChoice } from "@/lib/api-types";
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

async function mount(
  t: TestContext,
  lookup: typeof toolsApi.getModelEndpoints,
  options: { lastUsed?: Record<string, RuntimeChoice>; start?: Partial<BotEditorForm>; startEndpoints?: ModelEndpoint[] } = {},
) {
  // Fail closed: no component in this tree may escape the offline API fixtures.
  let unexpected = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    // The Add model dialog reads the connected providers.
    if (String(input).endsWith("/v1/providers")) return Response.json({ providers: [] });
    unexpected += 1;
    throw new Error("Unexpected network request in offline component test");
  });
  const requests = t.mock.method(toolsApi, "getModelEndpoints", lookup);
  t.mock.method(toolsApi, "getModelHarnesses", async () => ({ harnesses }));
  const query = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } },
  });
  query.setQueryData(modelEndpointsQueryKey({ kind: "chat" }), [oldEndpoint]);
  query.setQueryData(["model-catalog", "harnesses"], { harnesses });
  query.setQueryData(runtimeSettingsKey(GLOBAL_SETTINGS), { settings: [] });
  query.setQueryData(["config-schema"], { settings: { timeout_seconds: { default: 600 }, agent_compact_threshold: { default: 200_000 } } });
  // TASK-4776: what does its background jobs, and what could.
  query.setQueryData(["model-catalog", "endpoints", "scope", "jobs"], [oldEndpoint]);
  query.setQueryData(["bot-job-model", "fixture-bot", options.start?.endpoint_id ?? oldEndpoint.id], {
    choice: "shared", shared: { ref: "s@x", name: "Shared fixture", problem: null }, own: { ref: null, name: null, problem: null },
  });
  // TASK-2836: the fallback picker's own (harness-scoped) list.
  query.setQueryData(["model-catalog", "endpoints", "harness", "claude-code"], []);
  if (options.start?.agent_backend) {
    query.setQueryData(modelEndpointsQueryKey({ kind: "agent", backend: options.start.agent_backend }), options.startEndpoints ?? []);
  }
  let current!: BotEditorForm;
  let discard!: () => void;
  let edit!: (changes: Partial<BotEditorForm>) => void;
  function Editor() {
    const [saved] = useState<BotEditorForm>({
      ...blankBotDraft(), name: "fixture-bot", system_prompt: "Fixture prompt",
      endpoint_id: oldEndpoint.id, default_model: oldEndpoint.model_key, harness: "chat",
      agent_session_key: "fixture-session", agent_timeout: "45", agent_effort: "low",
      agent_max_turns: "3", agent_subagent_model: "fixture-subagent",
      ...options.start,
    });
    const [form, setForm] = useState<BotEditorForm | null>(saved);
    assert.ok(form);
    discard = () => setForm(saved);
    edit = (changes) => setForm((prev) => prev && { ...prev, ...changes });
    current = form;
    return <ConfigurationSection slug="fixture-bot" form={form} setForm={setForm}
      onVisibleEndpointsChange={ignoreVisibleEndpoints} subagentModels={[]} routeEndpoints={[]}
      globalPromptCacheTtl={null} saved={saved} lastUsed={options.lastUsed} />;
  }
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<MemoryRouter><QueryClientProvider client={query}><Editor /></QueryClientProvider></MemoryRouter>));
  return {
    host, query, requests,
    get form() { return current; },
    discard: () => act(async () => discard()),
    /** A change made in another section of the same form. */
    edit: (changes: Partial<BotEditorForm>) => act(async () => edit(changes)),
    async cleanup() {
      await act(async () => root.unmount());
      query.clear();
      host.remove();
      assert.equal(unexpected, 0, "All requests must stay inside mocked toolsApi");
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

test("TASK-4345: the effort choice offers only the picked model's levels", async (t) => {
  const picked = endpoint(31, { harness: "claude-proxy", reasoning_efforts: ["low", "high"] });
  const ui = await mount(t, async () => ({ endpoints: [picked] }), {
    start: { agent_backend: "claude-code", harness: "claude-proxy", endpoint_id: picked.id, agent_effort: "xhigh" },
    startEndpoints: [picked],
  });
  try {
    const field = [...ui.host.querySelectorAll("label")].find((node) => node.firstElementChild?.textContent === "Effort");
    const trigger = field?.querySelector<HTMLButtonElement>('button[role="combobox"]');
    assert.match(trigger?.textContent ?? "", /SDK default/);
    await act(async () => trigger?.click());
    assert.deepEqual([...document.querySelectorAll('[role="option"]')].map((node) => node.textContent), ["SDK default (high)", "Low", "High"]);
  } finally { await ui.cleanup(); }
});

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
    assert.match(status(ui.host), /Finding a model/);
    for (const key of ["agent_session_key", "agent_effort", "agent_max_turns", "agent_subagent_model"] as const) {
      assert.equal(ui.form[key], "", `${key} belongs to the previous runtime`);
    }
    assert.equal(ui.form.agent_timeout, "45", "the timeout is the bot's on every runtime");
    const refused = endpoint(23, {
      harness: "claude-code", eligibility: { eligible: false, state: "broken", reason: "Fixture route unavailable" },
    });
    await act(async () => pending.resolve({ endpoints: [proxyEndpoint, refused] }));
    assert.equal(ui.form.endpoint_id, proxyEndpoint.id);
    assert.equal(ui.form.default_model, "fixture-model");
    assert.equal(ui.form.harness, "claude-proxy", "Use the server's route harness, not the runtime name");
    assert.equal(profilePayload(ui.form, null, null, null).harness, "claude-proxy");
    assert.equal(status(ui.host), "", "a kept model needs no warning");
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
      assert.match(status(ui.host), /Choose a model for Claude Code before saving/);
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
    assert.match(status(ui.host), /Couldn't load the models. Choose one before saving/);
    await ui.edit({ default_voice: "fixture-voice" });
    assert.match(status(ui.host), /Couldn't load the models/);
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
    assert.equal(ui.form.agent_backend, "codex");
    assert.equal(ui.form.endpoint_id, codexEndpoint.id, "the Chat model carries over past the unresolved runtime");
    const newer = ui.form;
    const newerStatus = status(ui.host);
    await act(async () => pending.resolve({ endpoints: [proxyEndpoint] }));
    assert.equal(ui.form, newer);
    assert.equal(status(ui.host), newerStatus);
    assert.equal(ui.form.harness, "codex");
  } finally { await ui.cleanup(); }
});

test("TASK-4152: an unrelated edit during the lookup keeps both the edit and the found model", async (t) => {
  const pending = deferred<{ endpoints: ModelEndpoint[] }>();
  const ui = await mount(t, async () => pending.promise);
  try {
    await choose(ui.host, "Runtime", "Claude Code");
    await ui.edit({ default_voice: "fixture-voice" });
    await act(async () => pending.resolve({ endpoints: [proxyEndpoint] }));
    assert.equal(ui.form.default_voice, "fixture-voice");
    assert.equal(ui.form.endpoint_id, proxyEndpoint.id);
    assert.equal(status(ui.host), "");
  } finally { await ui.cleanup(); }
});

const listFor = (chat: ModelEndpoint[], agent: ModelEndpoint[]): typeof toolsApi.getModelEndpoints =>
  async (filters) => ({ endpoints: filters?.agentBackend === "claude-code" ? agent : filters?.harness === "chat" ? chat : [] });

test("TASK-4152: going back to a runtime without saving restores exactly what was there", async (t) => {
  const ui = await mount(t, listFor([oldEndpoint], [proxyEndpoint]));
  try {
    const saved = ui.form;
    // Codex has no route for this model, which used to lose the Chat model.
    for (const other of ["Codex", "Claude Code", "Codex", "Claude Code"]) {
      await choose(ui.host, "Runtime", other);
      await choose(ui.host, "Runtime", "Chat");
      assert.deepEqual(ui.form, saved, `Chat after ${other}`);
      assert.equal(status(ui.host), "");
    }
  } finally { await ui.cleanup(); }
});

test("TASK-4152: a model still carries over after passing through a runtime that can't run it", async (t) => {
  const ui = await mount(t, listFor([oldEndpoint], [proxyEndpoint]));
  try {
    await choose(ui.host, "Runtime", "Codex");
    assertCannotSave(ui.form);
    await choose(ui.host, "Runtime", "Claude Code");
    assert.equal(ui.form.endpoint_id, proxyEndpoint.id);
  } finally { await ui.cleanup(); }
});

test("TASK-4152: discard also forgets the picks made on the other runtime", async (t) => {
  const pending = deferred<{ endpoints: ModelEndpoint[] }>();
  const ui = await mount(t, async () => pending.promise);
  try {
    const saved = ui.form;
    await choose(ui.host, "Runtime", "Claude Code");
    await ui.discard();
    await act(async () => pending.resolve({ endpoints: [proxyEndpoint] }));
    assert.equal(ui.form, saved, "a late lookup must not touch a discarded form");
    assert.equal(status(ui.host), "");
  } finally { await ui.cleanup(); }
});

const subscription = endpoint(40, { model_key: "claude-model", auth_mechanism: "oauth", harness: "claude-code" });
const sameModelByKey = endpoint(41, { model_key: "claude-model" });
const agentStart = {
  agent_backend: "claude-code", harness: "claude-code", endpoint_id: 40, default_model: "claude-model", uses_tools: false,
};
const choice = (endpoint_id: number, extra: Partial<RuntimeChoice> = {}): RuntimeChoice =>
  ({ endpoint_id, secondary_endpoint_id: null, uses_tools: false, agent_backend_config: {}, ...extra });

test("TASK-4152: a saved agent switched to Chat gets its last Chat model, not its Claude model by API key", async (t) => {
  const ui = await mount(t, listFor([sameModelByKey, oldEndpoint], [subscription]), {
    start: agentStart, startEndpoints: [subscription],
    lastUsed: { chat: choice(oldEndpoint.id), "claude-code": choice(40) },
  });
  try {
    ui.query.setQueryData(modelEndpointsQueryKey({ kind: "chat" }), [sameModelByKey, oldEndpoint]);
    await choose(ui.host, "Runtime", "Chat");
    assert.equal(ui.form.endpoint_id, oldEndpoint.id);
    assert.equal(ui.form.default_model, "fixture-model");
    assert.equal(ui.form.harness, "chat");
    assert.equal(ui.form.uses_tools, false, "its own Chat setting wins over the former-agent default");
    assert.equal(status(ui.host), "");
  } finally { await ui.cleanup(); }
});

test("TASK-4152: with no Chat model to return to, a subscription model asks instead of moving to an API key", async (t) => {
  const ui = await mount(t, listFor([sameModelByKey], [subscription]), { start: agentStart, startEndpoints: [subscription] });
  try {
    ui.query.setQueryData(modelEndpointsQueryKey({ kind: "chat" }), [sameModelByKey]);
    await choose(ui.host, "Runtime", "Chat");
    assertCannotSave(ui.form);
    assert.match(status(ui.host), /Choose a model for Chat before saving/);
  } finally { await ui.cleanup(); }
});

test("TASK-4152: returning to an agent brings back its settings and fallback, never its old session", async (t) => {
  const ui = await mount(t, listFor([oldEndpoint], [proxyEndpoint, subscription]), {
    lastUsed: { "claude-code": choice(40, {
      secondary_endpoint_id: 77, agent_backend_config: { effort: "max", max_turns: 9 },
    }) },
  });
  try {
    await choose(ui.host, "Runtime", "Claude Code");
    const { endpoint_id, secondary_endpoint_id, agent_effort, agent_max_turns, agent_session_key } = ui.form;
    assert.deepEqual({ endpoint_id, secondary_endpoint_id, agent_effort, agent_max_turns, agent_session_key }, {
      endpoint_id: 40, secondary_endpoint_id: 77, agent_effort: "max", agent_max_turns: "9", agent_session_key: "",
    });
  } finally { await ui.cleanup(); }
});

test("TASK-4797: a fallback is offered only where it can take over, and a saved one that can't says so", async (t) => {
  const claude = endpoint(40, { harness: "claude-code" });
  const start = { agent_backend: "claude-code", harness: "claude-proxy", endpoint_id: 22 };
  const ui = await mount(t, listFor([oldEndpoint], [proxyEndpoint, claude]), { start: { ...start, secondary_endpoint_id: 77 }, startEndpoints: [proxyEndpoint, claude] });
  const row = () => [...ui.host.querySelectorAll("div.block")].find((node) => node.firstElementChild?.textContent === "Fallback Model");
  try {
    await act(async () => {
      ui.query.setQueryData(["model-catalog", "endpoints", "harness", "claude-code"],
        [endpoint(77, { display_name: "Saved fallback" }), endpoint(78, { display_name: "Other fallback" })]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.match(row()?.textContent ?? "", /Saved fallback.*Can't take over/s);
    await act(async () => row()!.querySelector("button")!.click());
    assert.doesNotMatch(document.body.textContent ?? "", /Other fallback/);
    await ui.edit({ harness: "claude-code", endpoint_id: 40 });
    assert.doesNotMatch(row()?.textContent ?? "", /Can't take over/);
    assert.match(document.body.textContent ?? "", /Other fallback/);
    await ui.edit({ ...start, secondary_endpoint_id: null });
    assert.ok(!row(), "nothing could take over and nothing is saved, so no fallback row");
  } finally { await ui.cleanup(); }
});

test("TASK-3996: an empty Timeout shows what the bot inherits: the default, or the global setting over it", async (t) => {
  const ui = await mount(t, listFor([proxyEndpoint], [proxyEndpoint]), {
    start: { ...agentStart, endpoint_id: 22, default_model: "fixture-model", agent_timeout: "" }, startEndpoints: [proxyEndpoint],
  });
  try {
    const field = [...ui.host.querySelectorAll("label")].find((node) => node.firstElementChild?.textContent === "Timeout (seconds)");
    const input = field?.querySelector("input");
    assert.equal(input?.placeholder, "600");
    await act(async () => {
      ui.query.setQueryData(runtimeSettingsKey(GLOBAL_SETTINGS), { settings: [{ key: "timeout_seconds", value: 900 }] });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(input?.placeholder, "900");
  } finally { await ui.cleanup(); }
});

test("TASK-4471: an empty Compact size shows the model's, then the shared one, and a size that can't work says why", async (t) => {
  const sized = (compact_threshold: number | null) => ({ ...proxyEndpoint, default_context_window: 400_000, compact_threshold });
  const ui = await mount(t, listFor([proxyEndpoint], [proxyEndpoint]), {
    start: { ...agentStart, endpoint_id: 22, default_model: "fixture-model" }, startEndpoints: [sized(250_000)],
  });
  try {
    const field = [...ui.host.querySelectorAll("label")].find((node) => node.firstElementChild?.textContent === "Compact size");
    const input = field?.querySelector("input");
    assert.ok(input);
    assert.equal(input.placeholder, "250,000");
    assert.match(field!.textContent!, /Leave blank to use the model’s setting \(250,000 tokens\)\./);
    const type = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    });
    await type("500000");
    assert.match(field!.textContent!, /This model holds up to 400,000 tokens\./);
    await type("99999");
    assert.match(field!.textContent!, /at least 100,000 tokens, or 0 for no BawtHub limit\./);
    await type("300000");
    assert.equal(input.getAttribute("aria-invalid"), null);
    assert.equal(ui.form.agent_compact_size, "300000");
    await act(async () => {
      ui.query.setQueryData(modelEndpointsQueryKey({ kind: "agent", backend: agentStart.agent_backend }), [sized(null)]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(input.placeholder, "200,000");
    await act(async () => {
      ui.query.setQueryData(modelEndpointsQueryKey({ kind: "agent", backend: agentStart.agent_backend }), [sized(0)]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.match(field!.textContent!, /model’s setting \(No BawtHub limit\)\./);
  } finally { await ui.cleanup(); }
});

test("TASK-3471: switching an agent that was never on Chat turns its tools on", async (t) => {
  const ui = await mount(t, listFor([proxyEndpoint], [proxyEndpoint]), {
    start: { ...agentStart, endpoint_id: 22, default_model: "fixture-model" }, startEndpoints: [proxyEndpoint],
  });
  try {
    ui.query.setQueryData(modelEndpointsQueryKey({ kind: "chat" }), [proxyEndpoint]);
    await choose(ui.host, "Runtime", "Chat");
    assert.equal(ui.form.agent_backend, "default");
    assert.equal(ui.form.uses_tools, true, "A former agent on Chat needs llm-bawt's tools");
    assert.equal(profilePayload(ui.form, null, null, null).uses_tools, true);
  } finally { await ui.cleanup(); }
});

const jobsTrigger = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('button[aria-label="Background jobs"]');

test("TASK-4776: background jobs run on the shared model or the bot's own, each named", async (t) => {
  const ui = await mount(t, async () => ({ endpoints: [oldEndpoint] }));
  try {
    assert.match(jobsTrigger(ui.host)?.textContent ?? "", /Shared job model \(Shared fixture\)/);
    await act(async () => jobsTrigger(ui.host)?.click());
    const own = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((node) => /own model/.test(node.textContent ?? ""));
    assert.equal(own?.textContent, "This bot's own model (Fixture model)");
    await act(async () => own?.click());
    assert.equal(ui.form.job_model_source, "own");
    assert.match(ui.host.textContent ?? "", /There's no backup model\. Pictures won't get captions\./);
    await ui.discard();
    assert.equal(ui.form.job_model_source, "shared");
  } finally { await ui.cleanup(); }
});

test("TASK-4776: a subscription model can't be picked for background jobs, and says so when it already was", async (t) => {
  const claude = endpoint(41, { harness: "claude-code", auth_mechanism: "oauth", display_name: "Fixture Claude" });
  const start = { agent_backend: "claude-code", harness: "claude-code" as const, endpoint_id: claude.id };
  const ui = await mount(t, async () => ({ endpoints: [claude] }), { start, startEndpoints: [claude] });
  try {
    await act(async () => jobsTrigger(ui.host)?.click());
    const own = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((node) => /own model/.test(node.textContent ?? ""));
    assert.equal(own?.getAttribute("aria-disabled"), "true");
    // The reason stands outside the dimmed choice, whether or not the menu is open.
    assert.match(ui.host.textContent ?? "", /This bot uses a subscription sign-in, so it can't run background jobs\./);
    await act(async () => own?.click());
    assert.equal(ui.form.job_model_source, "shared");
    await ui.edit({ job_model_source: "own" });
    assert.match(ui.host.textContent ?? "", /are skipped until you change its model or choose the shared one/);
    assert.doesNotMatch(ui.host.textContent ?? "", /This model writes summaries/);
  } finally { await ui.cleanup(); }
});
