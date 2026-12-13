import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelEndpoint } from "@/app/tools/api-types";
import { compatibleModels } from "@/lib/ui/modelGrouping";
import { routingModelQueryOptions } from "./useRouting";
import { candidateActivity, endpointRef, routingKey, routingModels, routingPreview, routingRequest, routingUrl, selectedEndpointId, setRoutingEligibility, type RoutingCandidate } from "./api";

const endpoint = (id: number, access = "route-a"): ModelEndpoint => ({ id, model_key: "model-a", access_path_key: access, access_vendor: "vendor-a", legacy_type: "claude-code", display_name: "Model A", upstream_model_id: "upstream-a" } as ModelEndpoint);
const candidate = (fields: Partial<RoutingCandidate> = {}): RoutingCandidate => ({ bot_id: "bot-a", enabled: true, configurable: true, eligible: true, available: true, last_message_at: null, pending_routes: 0, exclusion_reasons: [], ...fields });

test("routing URL and cache isolate user scope", () => {
  assert.equal(routingUrl("alice +bob", "/config"), "/api/chat/proxy/v1/message-routing/config?user_id=alice+%2Bbob");
  assert.notDeepEqual(routingKey("alice"), routingKey("bob"));
});
test("preview preserves explicit empty pool, per-send model, continuity and non-sending endpoint", async () => {
  const old = globalThis.fetch;
  let call: { url: string; options?: RequestInit } | undefined;
  globalThis.fetch = async (url, options) => { call = { url: String(url), options }; return Response.json({ state: "not_routed", candidates: [], reason: "empty_pool" }); };
  try {
    const signal = new AbortController().signal;
    const response = await routingPreview("alice", { candidate_bot_ids: [], model_endpoint_id: 42, session_policy: "reset_without_history", scope: "personal" }, signal);
    assert.equal(response.state, "not_routed");
    assert.match(call!.url, /\/preview\?user_id=alice$/);
    assert.equal(call!.options?.signal, signal);
    assert.deepEqual(JSON.parse(String(call!.options?.body)), { candidate_bot_ids: [], model_endpoint_id: 42, session_policy: "reset_without_history", scope: "personal", user_id: "alice" });
  } finally { globalThis.fetch = old; }
});
test("eligibility mutation sends only the chosen bot and explicit saved state", async () => {
  const old = globalThis.fetch;
  let body: unknown;
  globalThis.fetch = async (_url, options) => { assert.equal(options?.method, "PUT"); body = JSON.parse(String(options?.body)); return Response.json({ success: true }); };
  try { await setRoutingEligibility("alice", "bot-a", false); assert.deepEqual(body, { user_id: "alice", bot_id: "bot-a", enabled: false }); }
  finally { globalThis.fetch = old; }
});
test("missing user and denied writes never turn into successful settings", async () => {
  const old = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({ detail: "Protected bot" }, { status: 403 }); };
  try {
    await assert.rejects(() => routingRequest("", "/config"), /Select a user/);
    assert.equal(calls, 0);
    await assert.rejects(() => setRoutingEligibility("alice", "bot-a", true), /Protected bot/);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = old; }
});
test("server validation errors stay visible", async () => {
  const old = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ detail: [{ msg: "Invalid model endpoint" }] }, { status: 422 });
  try { await assert.rejects(() => routingPreview("alice", {}), /Invalid model endpoint/); }
  finally { globalThis.fetch = old; }
});
test("model selection preserves canonical route and refuses ambiguous legacy aliases", () => {
  const endpoints = [endpoint(1), endpoint(2, "route-b")];
  assert.equal(endpointRef(endpoints[0]), "model-a@route-a");
  assert.equal(selectedEndpointId("model-a@route-b", endpoints), 2);
  assert.equal(selectedEndpointId("model-a", endpoints), null);
  assert.equal(selectedEndpointId("model-a", [endpoints[0]]), 1);
  assert.equal(selectedEndpointId(null, endpoints), null);
  assert.equal(selectedEndpointId("missing", endpoints), null);
  const models = routingModels(endpoints);
  assert.deepEqual(models.map((item) => item.id), ["model-a@route-a", "model-a@route-b"]);
  assert.equal(models[0].type, "claude-code");
  assert.equal(models[0].provider_hint, "vendor-a");
});
test("cross-backend picker is explicit opt-in and ordinary backend filtering remains unchanged", () => {
  const models = [
    { id: "agent", type: "claude-code", model_id: "agent-model" },
    { id: "native", type: "codex", model_id: "native-model" },
    { id: "chat", type: "openai", model_id: "chat-model" },
  ];
  assert.deepEqual(compatibleModels(models, "claude-code").map((item) => item.id), ["agent"]);
  assert.deepEqual(compatibleModels(models, null).map((item) => item.id), ["chat"]);
  assert.deepEqual(compatibleModels(models, undefined, true), models);
  assert.deepEqual(compatibleModels(undefined, undefined, true), []);
});
test("schedule picker loads only explicit-thread harness routes and deduplicates shared endpoints", async () => {
  const old = globalThis.fetch;
  const paths: string[] = [];
  globalThis.fetch = async (url) => {
    paths.push(String(url));
    const harness = new URL(String(url), "https://example.test").searchParams.get("harness");
    assert.ok(harness === "claude-code" || harness === "claude-proxy");
    return Response.json({ endpoints: harness === "claude-code" ? [endpoint(1)] : [endpoint(1), endpoint(2, "proxy")] });
  };
  try {
    const result = await routingModelQueryOptions("schedule").queryFn();
    assert.deepEqual(result.endpoints.map((item) => item.id), [1, 2]);
    assert.equal(paths.length, 2);
    assert.notDeepEqual(routingModelQueryOptions("schedule").queryKey, routingModelQueryOptions("personal").queryKey);
  } finally { globalThis.fetch = old; }
});
test("activity distinguishes no history, unknown activity and old conversation time", () => {
  assert.equal(candidateActivity(candidate()), "No previous messages");
  assert.equal(candidateActivity(candidate({ eligible: false, exclusion_reasons: ["activity_unknown"] })), "activity unknown");
  assert.equal(candidateActivity(candidate({ last_message_at: "invalid" })), "Last message unknown");
  assert.equal(candidateActivity(candidate({ last_message_at: "2026-10-01T00:00:00Z" }), Date.parse("2026-10-03T00:00:00Z")), "Last message 2d ago");
});
test("chat picker admits a claude-code-typed route when the server says chat serves it", () => {
  const models = [
    { id: "key", type: "claude-code", model_id: "key-model", harnesses: ["chat", "claude-code"] },
    { id: "sub", type: "claude-code", model_id: "sub-model", harnesses: ["claude-code"] },
  ];
  assert.deepEqual(compatibleModels(models, null).map((item) => item.id), ["key"]);
  assert.deepEqual(compatibleModels(models, "claude-code").map((item) => item.id), ["key", "sub"]);
});
