import { test } from "node:test";
import assert from "node:assert/strict";
import { callerName, costText, helperRangeText, totalsByCaller, type UtilityUsageRow } from "./UtilityUsagePanel";
import { formatTokens } from "./usageParts";

const row = (day: string, caller: string, over: Partial<UtilityUsageRow> = {}): UtilityUsageRow => ({
  day, caller, calls: 1, input_tokens: 100, cache_read_tokens: 0, cache_write_tokens: 0,
  output_tokens: 10, estimated_calls: 0, failed_calls: 0, cost_usd: 0, unpriced_calls: 0, ...over,
});

test("sums days per caller and sorts busiest first", () => {
  const t = totalsByCaller([
    row("2026-11-14", "title", { calls: 24, input_tokens: 6102, output_tokens: 246 }),
    row("2026-11-14", "recall", { input_tokens: 5009, output_tokens: 143, estimated_calls: 1 }),
    row("2026-11-13", "title", { input_tokens: 118, output_tokens: 12, failed_calls: 1, cache_read_tokens: 5 }),
  ]);
  assert.deepEqual(t.map((x) => x.caller), ["title", "recall"]);
  assert.deepEqual(t[0], { caller: "title", calls: 25, input: 6220, cached: 5, output: 258, estimated: 0, failed: 1, cost: 0, unpriced: 0 });
  assert.equal(t[1].estimated, 1);
});

test("empty input gives no callers", () => {
  assert.deepEqual(totalsByCaller([]), []);
});

test("formats token counts compactly", () => {
  assert.equal(formatTokens(950), "950");
  assert.equal(formatTokens(1500), "1.5k");
  assert.equal(formatTokens(40_000), "40k");
  assert.equal(formatTokens(1_100_000), "1.1M");
});

test("a caller without a set name still reads as words", () => {
  assert.equal(callerName("title"), "Chat titles");
  assert.equal(callerName("memory_extraction"), "Memory extraction");
  assert.equal(helperRangeText(7), "7 days · UTC");
});

test("adds up cost, and never shows an unknown price as $0", () => {
  const [images] = totalsByCaller([
    row("2026-11-14", "image_captions", { cost_usd: 0.25 }),
    row("2026-11-13", "image_captions", { cost_usd: 0.06, unpriced_calls: 2 }),
  ]);
  assert.equal(images.cost, 0.31);
  assert.equal(images.unpriced, 2);
  assert.equal(callerName(images.caller), "Image descriptions");
  assert.equal(costText(images), "$0.31+");
  assert.equal(costText({ cost: 0.31, unpriced: 0 }), "$0.31");
  assert.equal(costText({ cost: 0, unpriced: 3 }), "Unpriced");
  assert.equal(costText({ cost: 0, unpriced: 0 }), "$0.00");
  assert.equal(costText({ cost: 0.00007, unpriced: 0 }), "<$0.001");
});

test("a server that sends no cost yet reads as unpriced", () => {
  const [t] = totalsByCaller([row("2026-11-14", "title", { calls: 4, cost_usd: undefined, unpriced_calls: undefined })]);
  assert.equal(costText(t), "Unpriced");
});
