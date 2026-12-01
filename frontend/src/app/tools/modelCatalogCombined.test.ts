import assert from "node:assert/strict";
import test from "node:test";
import type { ModelEndpoint } from "./api";
import { combinedRoutePayload, parseCombinedPricing, type CombinedRouteFields } from "./modelCatalogCombined";

const base: ModelEndpoint = { id: 101, model_id: 1, access_path_id: 1, model_key: "m", model_vendor: "anthropic",
  display_name: "M", access_path_key: "api", access_vendor: "anthropic", protocol: "anthropic-messages", base_url: null,
  auth_mechanism: "api-key", engine_kind: null, upstream_model_id: "m-api-2026", serving_config: {},
  context_window_override: null, tool_support_override: "native", pricing: { input: 3, output: 15 }, legacy_type: null };
const second: ModelEndpoint = { ...base, id: 102, access_path_id: 2, access_path_key: "sub", auth_mechanism: "oauth",
  upstream_model_id: "m-sub-latest", tool_support_override: null, pricing: { input: 0, output: 0, cache_read: 0.1, cache_write: 0.2 } };

// What the editor prefills: the first route's values.
const initial: CombinedRouteFields = { upstream_model_id: "m-api-2026", repo_id: "", filename: "", tool_support: "native",
  price_in: "3", price_out: "15", price_cache_read: "", price_cache_write: "" };
const save = (form: CombinedRouteFields) => {
  const parsed = parseCombinedPricing(form);
  assert.ok(!("error" in parsed));
  return [base, second].map((route) => combinedRoutePayload(route, form, initial, parsed.pricing));
};

test("untouched route fields keep each route's own values (description-only save)", () => {
  const [a, b] = save({ ...initial });
  assert.deepEqual([a.upstream_model_id, a.tool_support_override, a.pricing], ["m-api-2026", "native", { input: 3, output: 15 }]);
  assert.deepEqual([b.upstream_model_id, b.tool_support_override, b.pricing], ["m-sub-latest", null, { input: 0, output: 0, cache_read: 0.1, cache_write: 0.2 }]);
});

test("an edited field applies to every route; other fields stay per-route", () => {
  const [a, b] = save({ ...initial, price_out: "20" });
  assert.deepEqual(a.pricing, { input: 3, output: 20 });
  assert.deepEqual(b.pricing, { input: 0, output: 20, cache_read: 0.1, cache_write: 0.2 }, "only the edited price key changes");
  assert.equal(b.upstream_model_id, "m-sub-latest");
  assert.equal(b.tool_support_override, null);
});

test("clearing a price removes only that key; clearing all leaves null", () => {
  const [a, b] = save({ ...initial, price_out: "" });
  assert.deepEqual(a.pricing, { input: 3 });
  assert.deepEqual(b.pricing, { input: 0, cache_read: 0.1, cache_write: 0.2 });
  const [c] = save({ ...initial, price_in: "", price_out: "" });
  assert.equal(c.pricing, null);
});

test("bad price is reported", () => {
  assert.deepEqual(parseCombinedPricing({ ...initial, price_in: "-1" }), { error: "input pricing must be a non-negative number." });
});
