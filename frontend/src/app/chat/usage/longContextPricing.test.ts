import assert from "node:assert/strict";
import test from "node:test";

import {
  exceedsPricingThreshold,
  lookupPricingThreshold,
  PRICING_THRESHOLDS_QUERY_KEY,
  pricingThresholdNote,
} from "./longContextPricing";

test("no threshold means no warning", () => {
  assert.equal(exceedsPricingThreshold(5_000_000, null), false);
  assert.equal(exceedsPricingThreshold(5_000_000, undefined), false);
  assert.equal(exceedsPricingThreshold(5_000_000, 0), false);
});

test("warns once the turn reaches the threshold", () => {
  assert.equal(exceedsPricingThreshold(199_999, 200_000), false);
  assert.equal(exceedsPricingThreshold(200_000, 200_000), true);
  assert.equal(exceedsPricingThreshold(200_001, 200_000), true);
});

test("endpoint-qualified turn ids fall back to the bare catalog model", () => {
  const map = new Map([["claude-opus-5-5", 200_000], ["grok-4.7@xai-chat", 100_000]]);
  assert.equal(lookupPricingThreshold(map, "claude-opus-5-5@anthropic-oauth"), 200_000);
  assert.equal(lookupPricingThreshold(map, "grok-4.7@xai-chat"), 100_000);
  assert.equal(lookupPricingThreshold(map, "grok-4.7@xai-responses"), null);
  assert.equal(lookupPricingThreshold(map, "unknown"), null);
});

test("a catalog save's invalidation reaches the threshold query", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  const qc = new QueryClient();
  qc.setQueryData(PRICING_THRESHOLDS_QUERY_KEY, new Map());
  await qc.invalidateQueries({ queryKey: ["model-catalog"] }); // what a model catalog save does
  assert.equal(qc.getQueryState(PRICING_THRESHOLDS_QUERY_KEY)?.isInvalidated, true);
});

test("the note names the threshold", () => {
  assert.match(pricingThresholdNote(200_000), /200/);
  assert.match(pricingThresholdNote(200_000), /every token in the request/);
});
