import assert from "node:assert/strict";
import { test } from "node:test";

import type { ModelEndpoint } from "@/lib/api-types";

import { planBotDrop, planRouteDrop } from "./botModelMove";

function endpoint(id: number, modelKey: string, accessPathKey: string, eligibility?: ModelEndpoint["eligibility"]): ModelEndpoint {
  return {
    id,
    model_id: id,
    access_path_id: id,
    model_key: modelKey,
    model_vendor: "anthropic",
    display_name: modelKey,
    access_path_key: accessPathKey,
    access_vendor: "anthropic",
    protocol: "anthropic-messages",
    base_url: null,
    auth_mechanism: "api-key",
    engine_kind: null,
    upstream_model_id: modelKey,
    serving_config: {},
    context_window_override: null,
    tool_support_override: null,
    pricing: null,
    legacy_type: null,
    eligibility,
  };
}

const OK = { eligible: true, state: "ok", reason: null };
const NOT_CONNECTED = { eligible: false, state: "unconfigured", reason: "Anthropic API key is not connected." };

const opusApi = endpoint(1, "opus", "anthropic-api", NOT_CONNECTED);
const opusSub = endpoint(2, "opus", "anthropic-oauth", OK);
const sonnetSub = endpoint(3, "sonnet", "anthropic-oauth", OK);

test("the one usable route is saved, whatever the list order", () => {
  assert.deepEqual(planBotDrop(3, "opus", [opusApi, opusSub, sonnetSub]), { kind: "save", endpoint: opusSub });
  assert.deepEqual(planBotDrop(3, "opus", [opusSub, opusApi, sonnetSub]), { kind: "save", endpoint: opusSub });
});

test("two usable routes need a choice", () => {
  const opusApiOk = { ...opusApi, eligibility: OK };
  const plan = planBotDrop(3, "opus", [opusApiOk, opusSub]);
  assert.equal(plan.kind, "choose");
  assert.deepEqual(plan.kind === "choose" ? plan.endpoints.map((e) => e.id) : [], [1, 2]);
});

test("only refused routes refuse with the server's reason, never fall back", () => {
  assert.deepEqual(planBotDrop(3, "opus", [opusApi, sonnetSub]), { kind: "refused", reason: "Anthropic API key is not connected." });
});

test("a model the runtime doesn't list is unavailable", () => {
  assert.deepEqual(planBotDrop(3, "gpt", [opusSub, sonnetSub]), { kind: "unavailable" });
});

test("dropping on the bot's own model does nothing, even on another route of it", () => {
  assert.deepEqual(planBotDrop(1, "opus", [opusApi, opusSub]), { kind: "same" });
  assert.deepEqual(planBotDrop(2, "opus", [opusApi, opusSub]), { kind: "same" });
});

test("rows without a verdict (older server) stay usable; the save is the gate", () => {
  const legacy = endpoint(4, "haiku", "anthropic-oauth");
  assert.deepEqual(planBotDrop(null, "haiku", [legacy]), { kind: "save", endpoint: legacy });
});

test("a route drop saves exactly that route when it is usable", () => {
  assert.deepEqual(planRouteDrop(1, [2], [opusApi, opusSub]), { kind: "save", endpoint: opusSub });
});

test("a route drop on the bot's own route does nothing", () => {
  assert.deepEqual(planRouteDrop(2, [2], [opusApi, opusSub]), { kind: "same" });
});

test("a route drop on a refused route refuses with its reason, never picks a sibling", () => {
  assert.deepEqual(planRouteDrop(2, [1], [opusApi, opusSub]), { kind: "refused", reason: "Anthropic API key is not connected." });
});

test("a route the bot's runtime doesn't list is unavailable", () => {
  assert.deepEqual(planRouteDrop(2, [99], [opusApi, opusSub]), { kind: "unavailable" });
});
