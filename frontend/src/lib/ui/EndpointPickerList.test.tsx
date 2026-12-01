import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ModelEndpoint } from "@/app/tools/api-types";
import { EndpointPickerList } from "./EndpointPickerList";

const endpoint = (id: number, state: string, access = "anthropic-api"): ModelEndpoint => ({
  id, model_id: id, access_path_id: id, model_key: `model-${id}`, display_name: `Model ${id}`,
  model_vendor: "anthropic", access_vendor: "anthropic", access_path_key: access,
  protocol: "anthropic-messages", auth_mechanism: "api-key", base_url: null, engine_kind: null,
  upstream_model_id: null, serving_config: {}, context_window_override: null,
  tool_support_override: null, pricing: null, legacy_type: null,
  eligibility: { eligible: state === "ok", state, reason: state === "ok" ? null : "Route unavailable" },
});
function render(endpoints: ModelEndpoint[], value: number | null = null, query = "") {
  return renderToStaticMarkup(createElement(EndpointPickerList, { endpoints, value, query, onPick() {} }));
}

test("disconnected route group disappears, including search matches", () => {
  const rows = [endpoint(1, "unconfigured"), endpoint(2, "ok", "subscription")];
  assert.doesNotMatch(render(rows), /Model 1/);
  assert.match(render(rows), /Model 2/);
  assert.doesNotMatch(render(rows, null, "Model 1"), /Route unavailable/);
  assert.match(render(rows, null, "Model 1"), /No models match/);
});

test("only the current disconnected endpoint remains visible for recovery", () => {
  const html = render([endpoint(1, "unconfigured"), endpoint(2, "unconfigured")], 1);
  assert.match(html, /Model 1/); assert.match(html, /Route unavailable/);
  assert.doesNotMatch(html, /Model 2/);
});

test("reconnect restores the routes; unrelated failure states stay visible", () => {
  assert.match(render([endpoint(1, "ok")]), /Model 1/);
  for (const state of ["broken", "warning", "unknown", "local", "untracked"]) {
    assert.match(render([endpoint(1, state)]), /Model 1/);
  }
  const older = endpoint(1, "ok"); delete older.eligibility;
  assert.match(render([older]), /Model 1/);
});
