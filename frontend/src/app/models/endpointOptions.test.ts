import assert from "node:assert/strict";
import { test } from "node:test";

import type { ModelEndpoint } from "@/lib/api-types";

import {
  agentBackendForRuntime,
  endpointForRuntime,
  endpointQueryFilters,
  endpointScopeFor,
  groupEndpoints,
  harnessForPick,
  isSelectable,
  routeDescriptor,
  runtimeForAgentBackend,
  runtimeHarnesses,
} from "./endpointOptions";

function endpoint(overrides: Partial<ModelEndpoint> & Pick<ModelEndpoint, "id" | "model_key" | "access_path_key">): ModelEndpoint {
  return {
    model_id: overrides.id,
    access_path_id: overrides.id,
    model_vendor: "anthropic",
    display_name: overrides.model_key,
    access_vendor: "anthropic",
    protocol: "anthropic-messages",
    base_url: null,
    auth_mechanism: "api-key",
    engine_kind: null,
    upstream_model_id: overrides.model_key,
    serving_config: {},
    context_window_override: null,
    tool_support_override: null,
    pricing: null,
    legacy_type: null,
    ...overrides,
  };
}

const UNCONNECTED = { eligible: false, state: "unconfigured", reason: "Provider is not connected." };
const OK = { eligible: true, state: "ok", reason: null };

test("each runtime picks from its own endpoint list", () => {
  assert.deepEqual(endpointScopeFor("default"), { kind: "chat" });
  assert.deepEqual(endpointScopeFor(""), { kind: "chat" });
  assert.deepEqual(endpointScopeFor(null), { kind: "chat" });
  assert.deepEqual(endpointScopeFor("claude-code"), { kind: "agent", backend: "claude-code" });
  assert.deepEqual(endpointScopeFor("codex"), { kind: "agent", backend: "codex" });
  assert.deepEqual(endpointQueryFilters({ kind: "chat" }), { harness: "chat" });
  assert.deepEqual(endpointQueryFilters({ kind: "agent", backend: "codex" }), { agentBackend: "codex" });
});

test("a pick saves the harness the server stamped on the row", () => {
  const proxied = endpoint({ id: 1, model_key: "gpt", access_path_key: "openai-oauth", harness: "claude-proxy" });
  assert.equal(harnessForPick(proxied, { kind: "agent", backend: "claude-code" }), "claude-proxy");
  const unstamped = endpoint({ id: 2, model_key: "opus", access_path_key: "anthropic-oauth" });
  assert.equal(harnessForPick(unstamped, { kind: "agent", backend: "claude-code" }), "claude-code");
  assert.equal(harnessForPick(unstamped, { kind: "chat" }), "chat");
});

test("only a route the server refused is unselectable", () => {
  assert.equal(isSelectable({ eligibility: UNCONNECTED }), false);
  assert.equal(isSelectable({ eligibility: OK }), true);
  assert.equal(isSelectable({ eligibility: { eligible: true, state: "local", reason: null } }), true);
  assert.equal(isSelectable({}), true, "older server: no verdict, the save decides");
});

test("endpoints group by route with usable routes first and rows by name", () => {
  const sections = groupEndpoints([
    endpoint({ id: 1, model_key: "sonnet", access_path_key: "anthropic-api", eligibility: UNCONNECTED }),
    endpoint({ id: 2, model_key: "opus", access_path_key: "anthropic-api", eligibility: UNCONNECTED }),
    endpoint({ id: 3, model_key: "sonnet", access_path_key: "anthropic-oauth", auth_mechanism: "oauth", eligibility: OK }),
    endpoint({ id: 4, model_key: "opus", access_path_key: "anthropic-oauth", auth_mechanism: "oauth", eligibility: OK }),
    endpoint({
      id: 5, model_key: "gpt-5", access_path_key: "openai-oauth", access_vendor: "openai",
      protocol: "responses", auth_mechanism: "oauth", eligibility: OK, harness: "claude-proxy",
    }),
  ]);
  assert.deepEqual(sections.map((section) => section.accessPathKey), ["anthropic-oauth", "openai-oauth", "anthropic-api"]);
  assert.equal(sections[0].label, "Anthropic · Subscription");
  assert.equal(sections[2].label, "Anthropic · Messages API");
  assert.equal(sections[2].selectable, false);
  assert.equal(sections[2].eligibility?.reason, "Provider is not connected.");
  assert.deepEqual(sections[0].endpoints.map((row) => row.model_key), ["opus", "sonnet"]);
});

test("search matches the model or the route and drops empty routes", () => {
  const rows = [
    endpoint({ id: 1, model_key: "opus", access_path_key: "anthropic-oauth", auth_mechanism: "oauth" }),
    endpoint({ id: 2, model_key: "gpt-5", access_path_key: "openai-oauth", access_vendor: "openai", protocol: "responses", auth_mechanism: "oauth" }),
  ];
  assert.deepEqual(groupEndpoints(rows, "GPT").map((section) => section.accessPathKey), ["openai-oauth"]);
  assert.deepEqual(groupEndpoints(rows, "subscription").map((section) => section.accessPathKey), ["anthropic-oauth", "openai-oauth"]);
  assert.deepEqual(groupEndpoints(rows, "nothing"), []);
});

test("runtime transition preserves an exact usable endpoint ahead of sibling routes", () => {
  const exact = endpoint({ id: 1, model_key: "fixture-model", access_path_key: "fixture-chat", eligibility: OK });
  const sibling = endpoint({ id: 2, model_key: "fixture-model", access_path_key: "fixture-proxy", eligibility: OK });
  assert.equal(endpointForRuntime({ endpoint_id: 1, default_model: "fixture-model" }, [sibling, exact], "api-key"), exact);
});

test("runtime transition remaps only the same model on a unique selectable route", () => {
  const sibling = endpoint({ id: 2, model_key: "fixture-model", access_path_key: "local-anthropic", harness: "claude-proxy", eligibility: OK });
  const refused = endpoint({ id: 3, model_key: "fixture-model", access_path_key: "fixture-broken", eligibility: UNCONNECTED });
  const sameName = endpoint({ id: 4, model_key: "different-model", display_name: sibling.display_name, access_path_key: "fixture-other", eligibility: OK });
  assert.equal(endpointForRuntime({ endpoint_id: 1, default_model: "fixture-model" }, [refused, sameName, sibling], "api-key"), sibling);
  assert.equal(endpointForRuntime({ endpoint_id: 1, default_model: "fixture-model" }, [sameName], "api-key"), null);
  assert.equal(harnessForPick(sibling, { kind: "agent", backend: "claude-code" }), "claude-proxy");
});

test("runtime transition never keeps a refused exact route and never guesses among usable siblings", () => {
  const refused = endpoint({ id: 1, model_key: "fixture-model", access_path_key: "fixture-broken", eligibility: UNCONNECTED });
  const first = endpoint({ id: 2, model_key: "fixture-model", access_path_key: "fixture-a", eligibility: OK });
  const second = endpoint({ id: 3, model_key: "fixture-model", access_path_key: "fixture-b", eligibility: OK });
  const current = { endpoint_id: 1, default_model: "fixture-model" };
  assert.equal(endpointForRuntime(current, [refused], "api-key"), null);
  assert.equal(endpointForRuntime(current, [refused, first], "api-key"), first);
  assert.equal(endpointForRuntime(current, [refused, first, second], "api-key"), null);
  assert.equal(endpointForRuntime(current, [], "api-key"), null);
  assert.equal(endpointForRuntime({ endpoint_id: null, default_model: "" }, [first], "api-key"), null);
});

test("TASK-4152: a subscription model never moves to its API-key route by itself", () => {
  const apiKey = endpoint({ id: 2, model_key: "fixture-model", access_path_key: "fixture-api", eligibility: OK });
  const current = { endpoint_id: 1, default_model: "fixture-model" };
  assert.equal(endpointForRuntime(current, [apiKey], "oauth"), null);
  assert.equal(endpointForRuntime(current, [apiKey], null), null, "an unknown current route is not guessed");
  assert.equal(endpointForRuntime({ ...current, endpoint_id: 2 }, [apiKey], null), apiKey);
});

test("runtimes come from the server's harness list without proxy variants", () => {
  const runtimes = runtimeHarnesses([
    { key: "chat", protocol: "chat-completions", proxies: false },
    { key: "claude-code", protocol: "anthropic-messages", proxies: false },
    { key: "claude-proxy", protocol: "anthropic-messages", proxies: true },
    { key: "codex", protocol: "responses", proxies: false, bot_runtime: true },
    { key: "background", protocol: "chat-completions", proxies: false, bot_runtime: false },
  ]);
  assert.deepEqual(runtimes.map((runtime) => runtime.key), ["chat", "claude-code", "codex"]);
  assert.equal(agentBackendForRuntime("chat"), "default");
  assert.equal(agentBackendForRuntime("codex"), "codex");
  assert.equal(runtimeForAgentBackend("default"), "chat");
  assert.equal(runtimeForAgentBackend(""), "chat");
  assert.equal(runtimeForAgentBackend("claude-code"), "claude-code");
});

test("the two OpenAI subscription routes get distinct labels", () => {
  const sub = { access_vendor: "openai", protocol: "responses" as const, auth_mechanism: "oauth", engine_kind: null, model_key: "sample", upstream_model_id: null };
  assert.equal(routeDescriptor({ ...sub, access_path_key: "openai-chatgpt-app" }).label, "OpenAI · ChatGPT app");
  assert.equal(routeDescriptor({ ...sub, access_path_key: "openai-oauth" }).label, "OpenAI · Codex subscription");
});

test("groupEndpoints names each account and searches by it", async () => {
  const { groupEndpoints } = await import("./endpointOptions");
  const mk = (id: number, access: string) => ({
    id, model_id: id, access_path_id: id, model_key: `m-${id}`, display_name: `Model ${id}`,
    model_vendor: "anthropic", access_vendor: "anthropic", access_path_key: access,
    protocol: "anthropic-messages", auth_mechanism: "oauth", base_url: null, engine_kind: null,
    upstream_model_id: null, serving_config: {}, context_window_override: null,
    tool_support_override: null, pricing: null, legacy_type: null,
  });
  const names: Record<string, string> = { "anthropic-oauth": "Claude", "anthropic-oauth-2": "Claude account 2" };
  const rows = [mk(1, "anthropic-oauth"), mk(2, "anthropic-oauth-2")] as Parameters<typeof groupEndpoints>[0];
  const sections = groupEndpoints(rows, "", (key) => names[key]);
  assert.deepEqual(sections.map((s) => s.account), ["Claude", "Claude account 2"]);
  assert.deepEqual(groupEndpoints(rows, "account 2", (key) => names[key]).map((s) => s.accessPathKey), ["anthropic-oauth-2"]);
});
