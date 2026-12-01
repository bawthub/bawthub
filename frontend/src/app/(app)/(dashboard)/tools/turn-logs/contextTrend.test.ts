import assert from "node:assert/strict";
import test from "node:test";
import type { ContextTrendSnapshot } from "@/app/tools/api";
import type { ContextTrendCoverage } from "@/app/tools/api";
import { botTurnSearch, pickTrendBot, trendCategory, trendCoverage, trendSegments, trendTotal, trendTurnSearch, turnBelongsToBot, valueCategories } from "./contextTrend";

const row: ContextTrendSnapshot = {
  turn_id: "turn", bot_id: "bot", created_at: "2026-10-27T10:00:00Z",
  session_start: "seeded", resident_tokens: 53, resident_source: "claude_sdk_context",
  cli_total_tokens: 50, tool_result_tokens: 12,
  categories: [
    { name: "Messages", tokens: 20, is_deferred: false },
    { name: "System prompt", tokens: 10, is_deferred: false },
    { name: "MCP server instructions", tokens: 5, is_deferred: false },
    { name: "Skills", tokens: 15, is_deferred: false },
    { name: "MCP tools", tokens: 500, is_deferred: true },
    { name: "Free space", tokens: 1000, is_deferred: false },
  ],
};

test("first-turn chart stacks prompt content in the agreed order without capacity or deferred catalog", () => {
  assert.deepEqual(trendSegments(row).map((item) => [item.name, item.tokens]), [
    ["Skills", 15], ["MCP tools", 5], ["System prompt", 10], ["Messages", 20],
  ]);
  assert.equal(trendTotal(row), 50);
  assert.equal(trendCategory(row, "MCP tools"), 5);
  assert.equal(row.tool_result_tokens, 12); // subset is reported separately, never stacked
});

// TASK-1595: the values row and table must add up to the stacked bar.
test("value categories always include System tools and Memory files, plus any other stacked category", () => {
  assert.deepEqual(valueCategories([row]), [
    "Skills", "MCP tools", "System prompt", "Memory files", "Messages", "System tools",
  ]);
  const withAgents = { ...row, categories: [...row.categories,
    { name: "Agents", tokens: 7, is_deferred: false }, { name: "System tools", tokens: 30, is_deferred: false }] };
  assert.deepEqual(valueCategories([withAgents]), [
    "Skills", "MCP tools", "System prompt", "Memory files", "Messages", "System tools", "Agents",
  ]);
  const values = valueCategories([withAgents]).reduce((sum, name) => sum + trendCategory(withAgents, name), 0);
  assert.equal(values, trendTotal(withAgents));
});

test("first-turn chart uses only the page's selected bot", () => {
  const bots = [{ slug: "first" }, { slug: "page" }];
  assert.equal(pickTrendBot(bots, "page")?.slug, "page");
  assert.equal(pickTrendBot(bots, "first")?.slug, "first");
  assert.equal(pickTrendBot(bots, "gone"), undefined);
  assert.equal(pickTrendBot(bots, null), undefined);
});

test("chart selection links the exact bot and turn while clearing a conflicting list filter", () => {
  const params = new URLSearchParams("user=owner&filter=errors&limit=25");
  assert.equal(trendTurnSearch(params, { bot_id: "bot b", turn_id: "turn/1" }),
    "user=owner&limit=25&bot=bot+b&turn_id=turn%2F1");
  assert.equal(params.get("filter"), "errors"); // never mutate router-owned params
});

test("switching bots clears the old turn and filter but keeps other query context", () => {
  const params = new URLSearchParams("user=owner&bot=a&turn_id=turn-a&filter=errors&limit=25");
  assert.equal(botTurnSearch(params, "b"), "user=owner&bot=b&limit=25");
  assert.equal(params.get("turn_id"), "turn-a");
  assert.equal(turnBelongsToBot({ id: "turn-a", bot_id: "a", created_at: "now" }, "b"), false);
  assert.equal(turnBelongsToBot({ id: "turn-a", created_at: "now" }, "b"), false);
  assert.equal(turnBelongsToBot({ id: "turn-b", bot_id: "b", created_at: "now" }, "b"), true);
});

// TASK-1677: the chart must say what it covers, never imply a full 90-day history.
const day = (iso: string) => iso.slice(0, 10);
const cov = (over: Partial<ContextTrendCoverage>): ContextTrendCoverage => ({
  tracking_since: "2026-10-27T21:03:00Z", window_start: "2026-08-10T12:00:00Z",
  eligible: 3, shown: 3, untracked_turns: 1038, eligible_is_lower_bound: false, ...over,
});

test("partial coverage discloses the tracking start and untracked turns", () => {
  const text = trendCoverage(cov({}), 90, day);
  assert.equal(text.range, "since 2026-10-27");
  assert.deepEqual(text.lines, [
    "3 verified first turns since 2026-10-27.",
    "Tracking began 2026-10-27. 1,038 earlier turns from this bot in the last 90 days came before that and can't be charted.",
  ]);
  assert.equal(text.gap, "Not tracked before 2026-10-27");
});

test("the series limit is disclosed as newest N of M with an older-starts gap", () => {
  const text = trendCoverage(cov({ eligible: 143, shown: 60 }), 90, day);
  assert.equal(text.lines[0], "Showing the newest 60 of 143 verified first turns since 2026-10-27.");
  assert.equal(text.gap, "Older starts not shown");
});

test("a truncated candidate scan reports the eligible count as a lower bound", () => {
  const text = trendCoverage(cov({ eligible: 60, shown: 60, eligible_is_lower_bound: true }), 90, day);
  assert.equal(text.lines[0], "Showing the newest 60 of at least 60 verified first turns since 2026-10-27.");
  assert.equal(text.gap, "Older starts not shown");
});

test("full-window coverage keeps the 90-day range and marks no gap", () => {
  const text = trendCoverage(cov({ tracking_since: "2026-01-01T00:00:00Z", untracked_turns: 0 }), 90, day);
  assert.equal(text.range, "in the last 90 days");
  assert.deepEqual(text.lines, ["3 verified first turns since 2026-08-10."]);
  assert.equal(text.gap, null);
});

test("singular counts and a start with no earlier activity read correctly", () => {
  const text = trendCoverage(cov({ eligible: 1, shown: 1, untracked_turns: 0 }), 90, day);
  assert.deepEqual(text.lines, [
    "1 verified first turn since 2026-10-27.",
    "Tracking began 2026-10-27; nothing earlier can be charted.",
  ]);
  assert.equal(text.gap, null);
});

test("no markers yet, or an older backend, never claims a complete history", () => {
  assert.deepEqual(trendCoverage(cov({ tracking_since: null, untracked_turns: null, eligible: 0, shown: 0 }), 90, day).lines,
    ["No session-start markers have been recorded yet."]);
  const legacy = trendCoverage(undefined, 90, day);
  assert.match(legacy.lines[0], /^Coverage unknown: .*isn't a complete history\.$/);
  assert.equal(legacy.gap, null);
});
