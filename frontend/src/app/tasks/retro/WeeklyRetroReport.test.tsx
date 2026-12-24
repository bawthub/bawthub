import assert from "node:assert/strict";
import test, { after } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { RETRO_NOTES, retroTotals, summarizeRetro, type RetroTurn, type WeeklyRetro } from "@/lib/taskRetro";
import { WeeklyRetroReport } from "./WeeklyRetroReport";
import { compact, costSlices, dateRange, nextSort, percentText, roleRows, shareOf, sortRows, tokenTotal } from "./weeklyRetroRows";

const turn = (id: string, bot: string, task: string, cost: number | null, requests: number | null = 2): RetroTurn => ({
  id, bot_id: bot, task_ref: task, created_at: "2026-11-03T00:00:00.000Z", ended_at: null, attribution_source: "exact",
  trigger_message_id: null, candidate_task_refs: [task], linked_tasks: [task], message_kind: null, billing_mode: "subscription",
  vendor: "anthropic", cost_usd: cost, fresh_input_tokens: 10, cache_read_tokens: 90, cache_write_tokens: 5,
  output_tokens: 3, model_requests: requests,
});
function weekly(turns: RetroTurn[], left: RetroTurn[] = [], warnings: string[] = []): WeeklyRetro {
  const refs = [...new Set(turns.map((t) => t.task_ref!))];
  return {
    start: "2026-11-02T00:00:00.000Z", end: "2026-11-09T00:00:00.000Z",
    ...summarizeRetro(turns, turns.length + left.length, 0, new Map([["robin", ["coder"]]]), null),
    tasks: refs.map((shortId) => ({ shortId, title: `Title ${shortId}`, status: "IN_PROGRESS",
      totals: retroTotals(turns.filter((t) => t.task_ref === shortId)) })),
    unattributed: retroTotals(left), warnings: [...warnings, ...RETRO_NOTES],
  };
}
const client = new QueryClient();
after(() => client.clear()); // rendered queries leave GC timers that hold the test process open
const html = (data: WeeklyRetro) => renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter>
  <WeeklyRetroReport data={data} query="from=2026-11-02&to=2026-11-08&bots=robin" />
</MemoryRouter></QueryClientProvider>);

const row = (key: string, cost: number | null) => ({ key, label: key, totals: retroTotals([turn(key, "robin", key, cost)]) });

test("sorting keeps missing values last in both directions, and zero is a value", () => {
  const rows = [row("none", null), row("zero", 0), row("big", 3), row("small", 1)];
  const keys = (descending: boolean) => sortRows(rows, { metric: "cost", descending }).map((r) => r.key);
  assert.deepEqual(keys(true), ["big", "small", "zero", "none"]);
  assert.deepEqual(keys(false), ["zero", "small", "big", "none"]);
  assert.equal(shareOf(0, 4), 0);
  assert.equal(shareOf(null, 4), null);
  assert.equal(shareOf(0, 0), null);
  assert.deepEqual(nextSort({ metric: "cost", descending: true }, "cost"), { metric: "cost", descending: false });
  assert.deepEqual(nextSort({ metric: "cost", descending: false }, "tokens"), { metric: "tokens", descending: true });
});

test("tokens add fresh input, cache reads and output, never cache writes", () => {
  const one = turn("1", "robin", "TASK-1", 1);
  assert.equal(tokenTotal(retroTotals([one])), 103);
  assert.equal(tokenTotal(retroTotals([{ ...one, fresh_input_tokens: null, cache_read_tokens: null }])), 3);
  assert.equal(tokenTotal(retroTotals([{ ...one, fresh_input_tokens: null, cache_read_tokens: null, output_tokens: null }])), null);
  assert.deepEqual([3723224279, 448669680, 18210, 0, null].map(compact), ["3.7B", "449M", "18.2K", "0", "—"]);
});

test("cost by role keeps five slices at most and leaves out unpriced roles", () => {
  assert.deepEqual(costSlices([row("a", 3), row("none", null), row("b", 1)]).map((s) => [s.label, s.share]), [["a", 75], ["b", 25]]);
  assert.deepEqual(costSlices([6, 5, 4, 3, 2, 1].map((n) => row(`r${n}`, n))).map((s) => [s.label, s.cost]),
    [["r6", 6], ["r5", 5], ["r4", 4], ["r3", 3], ["Other", 3]]);
  assert.deepEqual(costSlices([row("none", null)]), []);
});

test("percentages never round a part up to the whole or a real amount to zero", () => {
  assert.equal(percentText(99.98), "99.9%");
  assert.equal(percentText(100), "100%");
  assert.equal(percentText(0.01), "<0.1%");
  assert.equal(percentText(0), "0%");
  assert.equal(percentText(84), "84%");
});

test("date ranges spell out only what differs", () => {
  assert.equal(dateRange("2026-11-02", "2026-11-08"), "Nov 2–8, 2026");
  assert.equal(dateRange("2026-11-30", "2026-12-06"), "Nov 30 – Dec 6, 2026");
  assert.equal(dateRange("2026-12-28", "2027-01-03"), "Dec 28, 2026 – Jan 3, 2027");
  assert.equal(dateRange("2026-11-02", "2026-11-02"), "Nov 2, 2026");
});

test("one role from review messages and from tags is one row", () => {
  const rows = roleRows([
    { key: "reviewer (current tags; inferred)", totals: retroTotals([turn("1", "robin", "x", 2)]) },
    { key: "arbiter + coder (current tags; inferred)", totals: retroTotals([]) },
    { key: "reviewer (delivery kind)", totals: retroTotals([turn("2", "wren", "x", null)]) },
    { key: "unknown role", totals: retroTotals([]) },
  ]);
  assert.deepEqual(rows.map((r) => r.label), ["Reviewer", "Arbiter + coder", "Unknown role"]);
  const { turns, metrics, cacheReadPct } = rows[0].totals;
  assert.deepEqual([turns, metrics.cost_usd.value, metrics.cost_usd.measured, metrics.output_tokens.value, cacheReadPct], [2, 2, 1, 6, 90]);
});

test("a merged role shows cache reuse only from turns reporting both reads and fresh input", () => {
  const reuse = (...counts: [fresh: number | null, read: number | null][][]) => roleRows(counts.map((turns, i) => ({
    key: `reviewer (source ${i})`,
    totals: retroTotals(turns.map(([fresh, read]) => ({ ...turn("1", "robin", "x", 1), fresh_input_tokens: fresh, cache_read_tokens: read }))),
  })))[0].totals.cacheReadPct;
  assert.equal(reuse([[100, null]], [[null, 900]]), null);
  assert.equal(reuse([[100, null]], [[50, 50]]), 50);
  assert.equal(reuse([[10, 90]], [[90, 10]]), 50);
  assert.equal(reuse([[10, 90]], [[90, 10], [5, null]]), null);
});

test("rows show all four figures, with missing prices, unlinked work, task links and only this read's warnings", () => {
  const page = html(weekly(
    [turn("1", "robin", "TASK-1", 2), turn("2", "robin", "TASK-1", null), turn("3", "wren", "TASK-2", null)],
    [turn("4", "robin", "TASK-9", 7)], ["Usage read was cut short."]));
  assert.match(page, /aria-label="Title TASK-1, Cost \$2\.00, Tokens 206, Turns 2, Requests 4"/);
  assert.match(page, /aria-label="Title TASK-2, Cost not reported, Tokens 103, Turns 1, Requests 2"/);
  assert.match(page, /aria-label="Sort by Cost, descending"/);
  assert.match(page, /Unpriced turns<\/dt><dd>1</);
  assert.doesNotMatch(page, /partial|Unmeasured|Turns measured/i);
  assert.match(page, /Linked turns<\/span><b>75%/);
  assert.match(page, /\$7\.00/);
  assert.match(page, /href="\/tasks\/retro\?from=2026-11-02&amp;to=2026-11-08&amp;bots=robin&amp;taskModal=TASK-1"/);
  assert.match(page, /Usage read was cut short/);
  assert.doesNotMatch(page, /subscription invoice/);
  assert.doesNotMatch(page, /Show all/);
});

test("an empty range says so without inventing amounts", () => {
  const page = html(weekly([]));
  assert.match(page, /No task work recorded for these dates and filters/);
  assert.match(page, /no recorded quota-week snapshot/);
  assert.doesNotMatch(page, /\$0\.00|NaN|Infinity/);
});

test("long task lists start at the top five", () => {
  const page = html(weekly(Array.from({ length: 7 }, (_, i) => turn(`${i}`, "robin", `TASK-${i + 1}`, 10 - i))));
  assert.match(page, /Show all 7 tasks/);
  assert.match(page, /Title TASK-5/);
  assert.doesNotMatch(page, /Title TASK-6/);
});
