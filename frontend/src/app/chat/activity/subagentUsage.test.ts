import assert from "node:assert/strict";
import test from "node:test";
import { mergeSubagent, parentTokenTotal, parentTokenUsage } from "./subagentUsage";
import type { SubagentInfo } from "./agentActivity";
import { useChatStore } from "../useChatStore";

const sample = (patch: Partial<SubagentInfo> = {}): SubagentInfo => ({
  taskId: "task1", description: "Review", status: "running", updatedAt: 100,
  usage: { cumulative_tokens: 1000, total_tokens: 800, tool_uses: 4, duration_ms: 2000 },
  ...patch,
});

test("sparse and null updates preserve measured usage and names", () => {
  for (const usage of [undefined, null, { tool_uses: 5 }]) {
    const result = mergeSubagent(sample(), sample({ description: "", updatedAt: 101, usage }));
    assert.equal(result.usage?.cumulative_tokens, 1000);
    assert.equal(result.usage?.duration_ms, 2000);
    assert.equal(result.description, "Review");
  }
});

test("SDK estimates may jump but measured totals do not", () => {
  let value = sample();
  for (const total_tokens of [225, 9000, 0, 200]) {
    value = mergeSubagent(value, sample({ updatedAt: 101, usage: { total_tokens } }));
    assert.equal(parentTokenTotal([value]), 1000);
  }
});

test("duplicate and out-of-order snapshots do not add or regress", () => {
  const value = mergeSubagent(sample(), sample());
  const stale = mergeSubagent(value, sample({ updatedAt: 99, description: "old", usage: { cumulative_tokens: 100, tool_uses: 1 } }));
  assert.equal(stale.usage?.cumulative_tokens, 1000);
  assert.equal(stale.usage?.tool_uses, 4);
  assert.equal(stale.updatedAt, 100);
  assert.equal(stale.description, "Review");
});

test("late progress cannot resurrect a terminal task or lose final usage", () => {
  const done = mergeSubagent(sample(), sample({ status: "completed", updatedAt: 102, usage: null }));
  const replay = mergeSubagent(done, sample({ updatedAt: 103, usage: { cumulative_tokens: 1100 } }));
  assert.equal(replay.status, "completed");
  assert.equal(replay.usage?.cumulative_tokens, 1100);
});

test("unknown, measured zero, and legacy estimates are distinct", () => {
  assert.equal(parentTokenTotal([]), null);
  assert.equal(parentTokenTotal([sample({ usage: { total_tokens: 9000 } })]), null);
  assert.equal(parentTokenTotal([sample({ usage: { cumulative_tokens: 0 } })]), 0);
});

test("zero placeholder after real tools is unavailable, not zero usage or an SDK estimate", () => {
  const live = sample({ usage: { cumulative_tokens: 0, total_tokens: 9, tool_uses: 36 } });
  assert.equal(parentTokenTotal([live]), null);
  const done = mergeSubagent(live, sample({ status: "completed", updatedAt: 101,
    usage: { cumulative_tokens: 0, total_tokens: 89159, tool_uses: 36 } }));
  assert.equal(parentTokenTotal([done]), null);
  assert.equal(parentTokenTotal([sample({ usage: { cumulative_tokens: 0 } })], 36), null);
  const measured = mergeSubagent(live, sample({ updatedAt: 102, usage: { cumulative_tokens: 15243 } }));
  assert.equal(parentTokenTotal([measured]), 15243);
  assert.equal(parentTokenTotal([mergeSubagent(measured, live)]), 15243);
});

test("workflow sibling snapshots count the parent aggregate once", () => {
  assert.equal(parentTokenTotal([sample(), sample({ taskId: "task2", usage: { cumulative_tokens: 1200 } })]), 1200);
});

test("invalid numeric values cannot poison totals", () => {
  for (const cumulative_tokens of [NaN, Infinity, -1, 2.5]) {
    assert.equal(mergeSubagent(sample(), sample({ usage: { cumulative_tokens } })).usage?.cumulative_tokens, 1000);
    assert.equal(parentTokenTotal([sample({ usage: { cumulative_tokens } })]), null);
  }
});

test("store upserts use sparse, replay-safe merge", () => {
  const bot = "subagent-usage-test";
  const store = useChatStore.getState();
  store.upsertSubagent(bot, "parent", sample());
  store.upsertSubagent(bot, "parent", sample({ updatedAt: 101, usage: null }));
  assert.equal(useChatStore.getState().bots[bot].subagentsByToolUseId.parent[0].usage?.cumulative_tokens, 1000);
  store.upsertSubagent(bot, "parent", sample());
  assert.equal(useChatStore.getState().bots[bot].subagentsByToolUseId.parent.length, 1);
});

test("partial flag is sticky across sparse replay and only applies to measured totals", () => {
  const partial = mergeSubagent(sample(), sample({ updatedAt: 101, usage: { cumulative_tokens: 1200, cumulative_partial: true } }));
  const replay = mergeSubagent(partial, sample({ updatedAt: 102, usage: { cumulative_tokens: 1300 } }));
  assert.deepEqual(parentTokenUsage([replay]), { tokens: 1300, partial: true });
  assert.deepEqual(parentTokenUsage([sample({ usage: { cumulative_partial: true } })]), { tokens: null, partial: false });
});
