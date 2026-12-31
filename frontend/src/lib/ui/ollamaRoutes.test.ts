/** TASK-3734: one Ollama server's two routes read as Ollama and are offered once. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { CatalogModel, ModelAccessPath, ModelEndpoint } from "@/lib/api-types";
import type { OllamaPull } from "@/app/models/ollamaPullsLive";
import { planRouteDrop } from "@/app/tools/botModelMove";
import { buildAccessLanes } from "@/app/tools/ProviderAccessLanes";
import type { MovableBot } from "@/app/tools/useBotModelMove";
import { combinedRoutePayload, type CombinedRouteFields } from "@/app/tools/modelCatalogCombined";
import { accessLaneKindText, accessLaneLabel, botRouteSummary } from "@/app/tools/modelCatalogPresentation";

import { oneRoutePerServer } from "@/app/models/addModelRoutes";
import { connectionRoutes, endpointForRuntime, groupEndpoints, routeDescriptor, visiblePickerEndpoints } from "@/app/models/endpointOptions";
import { accessUseLabel, connectionLabel } from "@/app/models/modelAccessLabels";
import { groupModels } from "@/app/models/modelGrouping";
import { isSameConnection } from "@/app/models/modelProviders";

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

test("an Ollama Cloud model never reads as local; the same name elsewhere keeps its own route", () => {
  const cloud = { ...endpoint(4, agent, "big"), upstream_model_id: "big:120b-cloud" };
  const local = endpoint(5, agent, "small");
  assert.deepEqual(routeDescriptor(cloud), { provider: "ollama-cloud", label: "Ollama Cloud" });
  assert.equal(botRouteSummary({ harness: "claude-code" }, cloud).label, "Claude Code · Ollama Cloud");
  assert.deepEqual([[cloud], [local], [cloud, local]].map((routes) => accessLaneKindText(agent, routes)),
    ["Ollama Cloud", "Local", "Local and Ollama Cloud"]);
  assert.equal(routeDescriptor({ ...endpoint(6, gguf), upstream_model_id: "big-cloud" }).label, "Local · llama.cpp");
});

test("the pickers list Ollama's cloud models apart from its local ones", () => {
  const eligibility = { eligible: true, state: "local", reason: null };
  const rows = [{ ...endpoint(1, chat, "small"), eligibility }, { ...endpoint(2, chat, "big"), upstream_model_id: "big:cloud", eligibility }];
  assert.deepEqual(groupEndpoints(rows).map((s) => [s.key, s.label, s.eligibility?.state, s.endpoints.map((e) => e.id)]),
    [["ollama", "Local · Ollama", "local", [1]], ["ollama:ollama-cloud", "Ollama Cloud", "ok", [2]]]);
  const aliases = [{ id: "small", type: "ollama", model_id: "small:8b", access_path: "ollama" },
    { id: "big", type: "ollama", model_id: "big:cloud", access_path: "ollama" }];
  assert.deepEqual(groupModels(aliases, null).map((g) => [g.provider, g.models.map((m) => m.id)]), [["local", ["small"]], ["ollama-cloud", ["big"]]]);
});

test("the two routes share one name, which another access doesn't change", () => {
  assert.deepEqual([chat, agent].map((a) => accessLaneLabel(a, [chat, agent, gguf])), ["Ollama", "Ollama"]);
});

test("Models lists the server once: each model once, with the bots and downloads of both routes", () => {
  const paths = [agent, chat, gguf].map((path) => ({ ...path, eligibility: { eligible: path !== agent } })) as unknown as ModelAccessPath[];
  const routes = [endpoint(2, agent), endpoint(1, chat), endpoint(3, agent, "agent-only")];
  const models = ["sample", "agent-only"].map((key) => ({ key, display_name: key })) as CatalogModel[];
  const bots = [{ slug: "chatty", endpoint_id: 1 }, { slug: "coder", endpoint_id: 2 }, { slug: "solo", endpoint_id: 3 }] as MovableBot[];
  const pull = (id: string, access: string, model: string) => ({ id, access, model, state: "done" }) as OllamaPull;
  const lanes = buildAccessLanes(paths, routes, models, bots, new Map([["ollama", "Ollama"]]),
    [pull("new", "ollama-anthropic", "fresh:35b"), pull("added", "ollama-anthropic", "sample:8b")]);
  assert.deepEqual(lanes.map((lane) => lane.access.key), ["local-llamacpp", "ollama"]);
  const [, ollama] = lanes;
  assert.deepEqual(ollama.rows.map((row) => [row.route.id, row.bots.map((bot) => bot.slug)]), [[3, ["solo"]], [1, ["chatty", "coder"]]]);
  assert.deepEqual([ollama.label, ollama.botCount, ollama.ready, ollama.pulls.map((item) => item.id)], ["Ollama", 3, true, ["new"]]);
});

test("a bot dropped on an Ollama model gets the route its runtime can use", () => {
  const rows = [endpoint(1, chat), endpoint(2, agent)];
  const both = connectionRoutes(rows[1], rows).map((route) => route.id);
  assert.deepEqual(both, [1, 2]);
  assert.deepEqual(planRouteDrop(9, both, [rows[1]]), { kind: "save", endpoint: rows[1] });
  assert.deepEqual(planRouteDrop(9, both, rows), { kind: "save", endpoint: rows[0] });
  assert.deepEqual(planRouteDrop(2, both, rows), { kind: "same" });
  assert.deepEqual(planRouteDrop(9, both, []), { kind: "unavailable" });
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
  assert.deepEqual(visiblePickerEndpoints(rows, 2).map((e) => e.id), [2, 3]);
  assert.equal(groupEndpoints(visiblePickerEndpoints(rows, null)).length, 1);
  assert.equal(endpointForRuntime({ endpoint_id: 99, default_model: "sample" }, rows, "none")?.id, 1);
});

test("saving an Ollama model in the editor keeps its server name", () => {
  const form: CombinedRouteFields = { upstream_model_id: "sample:8b", repo_id: "", filename: "", tool_support: "",
    price_in: "", price_out: "", price_cache_read: "", price_cache_write: "" };
  assert.equal(combinedRoutePayload(endpoint(1, chat), form, form, null).upstream_model_id, "sample:8b");
  assert.equal(combinedRoutePayload(endpoint(1, gguf), form, form, null).upstream_model_id, null);
});
