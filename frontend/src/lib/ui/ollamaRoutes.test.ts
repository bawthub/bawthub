/** TASK-3734: one Ollama server's two routes read as Ollama and are offered once. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ModelEndpoint } from "@/app/tools/api-types";
import { combinedRoutePayload, type CombinedRouteFields } from "@/app/tools/modelCatalogCombined";
import { accessLaneKindText, accessLaneLabel, botRouteSummary, routeLabel } from "@/app/tools/modelCatalogPresentation";

import { oneRoutePerServer } from "./addModelRoutes";
import { endpointForRuntime, routeDescriptor, visiblePickerEndpoints } from "./endpointOptions";
import { accessUseLabel, connectionLabel } from "./modelAccessLabels";
import { isSameConnection } from "./modelProviders";

const chat = { key: "ollama", vendor: "local", protocol: "chat-completions" as const, auth_mechanism: "none", engine_kind: "ollama" };
const agent = { key: "ollama-anthropic", vendor: "local", protocol: "anthropic-messages" as const, auth_mechanism: "configured", engine_kind: null };
const gguf = { key: "local-llamacpp", vendor: "local", protocol: "chat-completions" as const, auth_mechanism: "none", engine_kind: "llama-cpp" };

const endpoint = (id: number, access: typeof chat | typeof agent | typeof gguf, model = "sample") => ({
  id, model_id: 1, access_path_id: id, model_key: model, model_vendor: "local", display_name: model,
  access_path_key: access.key, access_vendor: access.vendor, protocol: access.protocol, base_url: null,
  auth_mechanism: access.auth_mechanism, engine_kind: access.engine_kind, upstream_model_id: `${model}:8b`,
  serving_config: {}, context_window_override: null, tool_support_override: null, pricing: null, legacy_type: null,
}) as ModelEndpoint;

test("both routes are called Ollama, never by protocol or key", () => {
  for (const access of [chat, agent]) {
    assert.equal(routeDescriptor(endpoint(1, access)).label, "Local · Ollama");
    assert.equal(connectionLabel(access), "Ollama");
    assert.equal(accessUseLabel(access), "Chat bots and agents");
    assert.equal(accessLaneKindText(access), "Local");
    assert.equal(accessLaneLabel(access, [access, gguf]), "Ollama");
  }
  assert.equal(botRouteSummary({ harness: "claude-code" }, endpoint(1, agent)).label, "Claude Code · Ollama (local)");
});

test("listed side by side, the two routes say who uses them", () => {
  assert.deepEqual([chat, agent].map((a) => accessLaneLabel(a, [chat, agent, gguf])), ["Ollama · Chat bots", "Ollama · Agents"]);
  const rows = [endpoint(1, chat), endpoint(2, agent)];
  assert.deepEqual(rows.map((row) => routeLabel(row, rows).label), ["Ollama · Chat bots", "Ollama · Agents"]);
});

test("Add model lists the server once, on the asked-for route", () => {
  assert.deepEqual(oneRoutePerServer([chat, agent, gguf]).map((p) => p.key), ["ollama", "local-llamacpp"]);
  assert.deepEqual(oneRoutePerServer([chat, agent], "ollama-anthropic").map((p) => p.key), ["ollama-anthropic"]);
  assert.deepEqual(oneRoutePerServer([agent, gguf]).map((p) => p.key), ["ollama-anthropic", "local-llamacpp"]);
});

test("a download started on either route belongs to the one connection", () => {
  assert.equal(isSameConnection("ollama", "ollama-anthropic"), true);
  assert.equal(isSameConnection("ollama", "local-llamacpp"), false);
  assert.equal(isSameConnection("ollama", null), false);
});

test("the picker offers an Ollama model once and keeps the bot's current route", () => {
  const rows = [endpoint(1, chat), endpoint(2, agent), endpoint(3, agent, "agent-only")];
  assert.deepEqual(visiblePickerEndpoints(rows, null).map((e) => e.id), [1, 3]);
  assert.deepEqual(visiblePickerEndpoints(rows, 2).map((e) => e.id), [1, 2, 3]);
  assert.equal(endpointForRuntime({ endpoint_id: 99, default_model: "sample" }, rows)?.id, 1);
});

test("saving an Ollama model in the editor keeps its server name", () => {
  const form: CombinedRouteFields = { upstream_model_id: "sample:8b", repo_id: "", filename: "", tool_support: "",
    price_in: "", price_out: "", price_cache_read: "", price_cache_write: "" };
  assert.equal(combinedRoutePayload(endpoint(1, chat), form, form, null).upstream_model_id, "sample:8b");
  assert.equal(combinedRoutePayload(endpoint(1, gguf), form, form, null).upstream_model_id, null);
});
