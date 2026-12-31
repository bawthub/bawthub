import assert from "node:assert/strict";
import test from "node:test";
import { turn } from "./taskRetro.test";
import { retroTotals } from "./taskRetro";
import { spendOf, spendRows, withBilling, type UsageCharges } from "./usageSpend";

const charges: UsageCharges = {
  paths: {
    "anthropic-api": { kind: "api", vendor: "anthropic", key_name: null, connected_at: "2026-11-03T12:00:00Z" },
    "anthropic-oauth": { kind: "subscription", vendor: "anthropic", key_name: null, connected_at: null },
    ollama: { kind: "local", vendor: "local", key_name: null, connected_at: null },
  },
  background: [
    { path: "anthropic-api", earlier_key: false, model: "small", bot_id: "worker", calls: 3, unpriced: 1, cost_usd: "0.2" },
    { path: "anthropic-api", earlier_key: false, model: "small", bot_id: null, calls: 5, unpriced: 0, cost_usd: "0.4" },
  ],
  deleted: [{ path: "anthropic-api", earlier_key: true, model: null, calls: 2, unpriced: 0, cost_usd: "0.1" }],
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
