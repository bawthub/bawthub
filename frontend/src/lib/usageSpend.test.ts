import assert from "node:assert/strict";
import test from "node:test";
import { turn } from "./taskRetro.test";
import { retroTotals } from "./taskRetro";
import { spendOf, spendRows, tokensIn, tokensOf, tokenSum, withBilling, type UsageCharges } from "./usageSpend";

const charges: UsageCharges = {
  paths: {
    "anthropic-api": { kind: "api", vendor: "anthropic", key_name: null, connected_at: "2026-11-03T12:00:00Z" },
    "anthropic-oauth": { kind: "subscription", vendor: "anthropic", key_name: null, connected_at: null },
    ollama: { kind: "local", vendor: "local", key_name: null, connected_at: null },
  },
  background: [
    { path: "anthropic-api", earlier_key: false, model: "small", bot_id: "worker", calls: 3, unpriced: 1, cost_usd: "0.2", fresh_input_tokens: 30, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 6, uncounted: 0, slot: 0 },
    { path: "anthropic-api", earlier_key: false, model: "small", bot_id: null, calls: 5, unpriced: 0, cost_usd: "0.4", fresh_input_tokens: 50, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 10, uncounted: 0, slot: 0 },
  ],
  deleted: [{ path: "anthropic-api", earlier_key: true, model: null, calls: 2, unpriced: 0, cost_usd: "0.1", fresh_input_tokens: null, cache_read_tokens: null, cache_write_tokens: null, output_tokens: null, uncounted: 2, slot: 0 }],
  bots: { renamed: {}, deleted: [] },
};
const paid = (extra: Parameters<typeof turn>[0]) => turn({ billing_mode: "metered", model: "claude-opus-5-6@anthropic-api", ...extra });

test("a turn is dated against the key that pays its path now", () => {
  const rows = spendRows([paid({ created_at: "2026-11-03T11:59:00Z" }), paid({ created_at: "2026-11-03T12:00:00Z" })],
    charges, () => true, false).filter((r) => r.source === "chat");
  assert.deepEqual(rows.map((r) => [r.earlierKey, r.turns, r.cost]), [[true, 1, 0.1], [false, 1, 0.1]]);
});
test("the old long-context name is the same model, and an unknown price stays null", () => {
  const rows = spendRows([turn({ model: "claude-opus-5-6-1m@anthropic-oauth", cost_usd: null }),
    turn({ model: "claude-opus-5-6@anthropic-oauth", cost_usd: null })], charges, () => true, false);
  const chat = rows.filter((r) => r.source === "chat");
  assert.deepEqual(chat.map((r) => [r.model, r.turns, r.unpriced, r.cost]), [["claude-opus-5-6", 2, 2, null]]);
  assert.deepEqual(spendOf(chat), { api: null, subscription: null });
});
test("a turn that switched accounts is charged to each for its own part", () => {
  const earlier = turn({ billing_mode: "unknown", vendor: null, model: "claude-opus-5-6@anthropic-oauth", cost_usd: "3" });
  const switched = withBilling(paid({ cost_usd: "2", earlier }), charges.paths);
  const rows = spendRows([switched], charges, () => true, false).filter((r) => r.source === "chat");
  assert.deepEqual(rows.map((r) => [r.path, r.kind, r.turns, r.cost]),
    [["anthropic-oauth", "subscription", 1, 3], ["anthropic-api", "api", 1, 2]]);
});
test("a filter keeps only matching bots' background work, never work that names no bot", () => {
  const cost = (matches: boolean, everyone: boolean) =>
    spendRows([], charges, () => matches, everyone).reduce((n, r) => n + r.cost!, 0).toFixed(1);
  assert.deepEqual([cost(true, true), cost(true, false), cost(false, false)], ["0.7", "0.2", "0.0"]);
});
test("charges and estimates stay apart, and a turn without billing facts takes its path's", () => {
  const bare = turn({ billing_mode: "unknown", vendor: null, model: "m@anthropic-api", cost_usd: "3" });
  const totals = retroTotals([turn({ cost_usd: "5" }), withBilling(bare, charges.paths)]);
  assert.deepEqual(totals.spend, { api: 3, subscription: 5 });
  assert.equal(withBilling(turn({ billing_mode: "unknown", model: "m@ollama" }), charges.paths).billing_mode, "unknown");
  assert.equal(spendRows([turn({ billing_mode: "unknown", model: null })], charges, () => true, false)[0].kind, "unknown");
});
test("tokens add up across turns and time slots; missing counts are counted, and never 0", () => {
  const chat = [turn({ fresh_input_tokens: 10, cache_read_tokens: 90, cache_write_tokens: 5, output_tokens: 3 }),
    turn({ fresh_input_tokens: null, cache_read_tokens: null, output_tokens: 7 })];
  const later = { ...charges.background[1], slot: 3 };
  const rows = spendRows(chat, { ...charges, background: [charges.background[1], later] }, () => true, true);
  assert.deepEqual(rows.map((r) => [r.source, tokenSum(r.tokens), r.uncounted, r.turns]),
    [["chat", 110, 1, 2], ["background", 120, 0, 10], ["deleted", null, 2, 2]]);
  assert.deepEqual(tokensOf(rows), { cache_read_tokens: 90, cache_write_tokens: 5, fresh_input_tokens: 105, output_tokens: 30 });
});
test("cache writes come out of fresh input, and none recorded is not reported, never 0", () => {
  const parts = (fresh: number | null, writes: number | null) => {
    const { cache_write_tokens, fresh_input_tokens } = tokensIn({ cache_read_tokens: 1, cache_write_tokens: writes, fresh_input_tokens: fresh, output_tokens: 1 });
    return [cache_write_tokens, fresh_input_tokens];
  };
  assert.deepEqual([parts(100, 30), parts(100, 0), parts(100, null), parts(30, 30), parts(20, 30), parts(null, 30)],
    [[30, 70], [null, 100], [null, 100], [30, 0], [20, 0], [null, null]]);
});
