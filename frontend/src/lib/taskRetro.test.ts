import assert from "node:assert/strict";
import test from "node:test";
import { canonicalRef, retroProcess, retroTotals, summarizeRetro, withLinks, type RetroTurn, type ProcessReview } from "./taskRetro";

export const turn = (extra: Partial<RetroTurn> = {}): RetroTurn => ({
  id: "t1", bot_id: "worker", task_ref: "TASK-1", created_at: "2026-11-03T00:00:00.000Z",
  ended_at: "2026-11-03T00:01:00.000Z", attribution_source: "association",
  trigger_message_id: "trigger1", candidate_task_refs: ["TASK-1"], linked_tasks: ["TASK-1"],
  cost_usd: "0.1", fresh_input_tokens: 20, cache_read_tokens: 80, cache_write_tokens: 10,
  output_tokens: 5, model_requests: 2, billing_mode: "subscription", vendor: "anthropic", message_kind: null, model: "m@anthropic-oauth",
  ...extra,
});
test("partial sums preserve unknown values and per-metric coverage", () => {
  const result = retroTotals([turn(), turn({ cost_usd: null, fresh_input_tokens: null,
    cache_read_tokens: null, output_tokens: 0 }), turn({ cost_usd: "0.2", output_tokens: null })]);
  assert.ok(Math.abs(result.metrics.cost_usd.value! - 0.3) < 1e-10);
  assert.equal(result.metrics.cost_usd.coverage, 66.7);
  assert.equal(result.metrics.output_tokens.value, 5);
  assert.equal(result.metrics.output_tokens.coverage, 66.7);
  assert.equal(result.cacheReadPct, 80);
  assert.equal(retroTotals([]).metrics.cost_usd.value, null);
});
test("cache reuse never divides independently measured partial sums", () => {
  const result = retroTotals([turn(), turn({ fresh_input_tokens: null, cache_read_tokens: 1000 })]);
  assert.equal(result.cacheReadPct, 80);
});
test("a turn that switched accounts is one turn with both accounts' usage", () => {
  const first = turn({ cost_usd: "3", fresh_input_tokens: 100, cache_read_tokens: 0 });
  const switched = turn({ cost_usd: "2", billing_mode: "metered", model: "m@anthropic-api", earlier: first });
  const totals = retroTotals([switched, turn()]);
  assert.deepEqual([totals.turns, totals.metrics.model_requests.value, totals.metrics.output_tokens.value], [2, 6, 15]);
  assert.deepEqual([totals.spend.api, totals.spend.subscription], [2, 3.1]);
  assert.equal(totals.cacheReadPct, 53.3); // 160 of 300
  assert.equal(totals.metrics.cost_usd.coverage, 100);
  // One unpriced part leaves the turn unpriced, and keeps the part that is known.
  const partly = retroTotals([turn({ cost_usd: null, earlier: first })]).metrics.cost_usd;
  assert.deepEqual([partly.value, partly.measured], [3, 0]);
  // Only the part on the limited subscription counts towards its limit.
  const quota = { start: 1793491200, end: 1794096000, fetched_at: 1793750400, utilization_pct: 60,
    truncated: false, access_path: "anthropic-oauth", fleet: { turns: 1, priced_turns: 1, cost_usd: "30" } };
  assert.equal(summarizeRetro([switched], 1, 0, new Map(), quota).quota.estimatedPct, 6);
});
test("CUIDs and normalized TASK aliases identify one canonical task", () => {
  assert.equal(canonicalRef("cmabc", new Map([["cmabc", "TASK-1"]])), "TASK-1");
  assert.equal(canonicalRef("task-001", new Map()), "TASK-1");
});
test("combined role tags charge once, and coverage includes missing exact links", () => {
  const result = summarizeRetro([turn()], 3, 1, new Map([["worker", ["coder", "reviewer"]]]), null);
  assert.equal(result.byRole.length, 1);
  assert.equal(result.byRole[0].totals.turns, 1);
  assert.match(result.byRole[0].key, /coder \+ reviewer/);
  assert.equal(result.attribution.coverage, 33.3);
  assert.equal(result.quota.estimatedPct, null);
});
test("quota estimate uses snapshot-week subscription spend, never task lifetime dollars", () => {
  const snapshot = { start: 1793491200, end: 1794096000, fetched_at: 1793750400,
    utilization_pct: 60, truncated: false, access_path: "anthropic-oauth",
    fleet: { turns: 2, priced_turns: 2, cost_usd: "100" } };
  const second = turn({ id: "t5", cost_usd: "30", model: "m@anthropic-oauth-2" });
  assert.equal(summarizeRetro([second], 1, 0, new Map(), snapshot).quota.estimatedPct, null);
  const assigned = [
    // Another subscription's work, or work on an unnamed one, is not part of this limit.
    second, turn({ id: "t6", cost_usd: "30", model: null }),
    turn({ cost_usd: "10" }), turn({ id: "t2", cost_usd: "1000", billing_mode: "api" }),
    turn({ id: "t3", cost_usd: "30", created_at: "2026-10-31T23:59:59+00:00" }),
    turn({ id: "t4", cost_usd: "30", created_at: "2026-11-04T00:00:00+00:00" }),
  ];
  const result = summarizeRetro(assigned, 4, 0, new Map(), snapshot);
  assert.equal(result.quota.estimatedPct, 6);
  assert.equal(result.quota.pricedCoverage, 100);
  assert.match(result.quota.reason, /other subscriptions are outside/);
  assert.equal(summarizeRetro(assigned, 4, 0, new Map(), { ...snapshot, truncated: true }).quota.estimatedPct, null);
  assert.equal(summarizeRetro([], 0, 0, new Map(), snapshot).quota.estimatedPct, null);
  // All of the fleet's spend, where the floating-point sum lands just above the decimal one.
  const all = [turn({ cost_usd: "0.10" }), turn({ id: "t2", cost_usd: "0.20" })];
  const fleet = (cost_usd: string) => ({ ...snapshot, fleet: { turns: 2, priced_turns: 2, cost_usd } });
  assert.equal(summarizeRetro(all, 2, 0, new Map(), fleet("0.30")).quota.estimatedPct, 60);
  assert.equal(summarizeRetro(all, 2, 0, new Map(), fleet("0.29")).quota.estimatedPct, null);
});
test("one exact link decides the task, several leave it ambiguous, an explicit association stands", () => {
  const delivered = turn({ attribution_source: "delivery", candidate_task_refs: ["TASK-1"], linked_tasks: [] });
  assert.equal(withLinks(delivered, []), delivered);
  const one = withLinks(delivered, ["TASK-2"]);
  assert.deepEqual([one.task_ref, one.attribution_source, one.candidate_task_refs], ["TASK-2", "task_turn_link", ["TASK-1", "TASK-2"]]);
  const several = withLinks(delivered, ["TASK-1", "TASK-2"]);
  assert.deepEqual([several.task_ref, several.attribution_source], [null, "ambiguous"]);
  assert.equal(withLinks(turn(), ["TASK-2", "TASK-3"]).task_ref, "TASK-1");
});
test("process excludes COMMENT rounds, deduplicates fix revisions, never uses updatedAt", () => {
  const finding = { resolution: "FIXED", resolvedAt: "2026-11-03T01:00:00Z",
    resolutionRevision: "abc", resolvedByReviewId: null };
  const base: ProcessReview = { createdAt: "2026-11-03T00:00:00Z", verdict: "REQUEST_CHANGES",
    round: 1, rechecksReviewId: null, findings: [finding, { ...finding, resolvedAt: "2026-11-03T02:00:00Z" }] };
  const result = retroProcess("2026-11-01T00:00:00Z", "COMPLETED", [
    { type: "task.status_changed", createdAt: "2026-11-03T04:00:00Z", meta: { from: "REVIEW", to: "IN_PROGRESS" } },
  ], [base, { ...base, verdict: "COMMENT", round: null, findings: [] },
    { ...base, verdict: "APPROVE", round: 2, rechecksReviewId: "r1", findings: [] }], [turn()], 3);
  assert.equal(result.reviewDecisions, 2);
  assert.equal(result.reviewRounds, 1);
  assert.equal(result.rechecks, 1);
  assert.equal(result.fixCycles, 1);
  assert.equal(result.reopens, 1);
  assert.equal(result.lifetimeMs, null);
  assert.equal(result.completedAt, null);
  assert.equal(result.gateRuns, null);
  assert.equal(result.messages, 3);
});
