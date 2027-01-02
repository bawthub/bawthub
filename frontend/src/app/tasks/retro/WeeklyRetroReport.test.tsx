import assert from "node:assert/strict";
import test, { after } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { RETRO_NOTES, retroTotals, summarizeRetro, tokenTotal, type RetroTurn, type WeeklyRetro } from "@/lib/taskRetro";
import { spendOf, spendRows, type UsageCharges } from "@/lib/usageSpend";
import { timeSlots, usageByBot, usageTimeline } from "@/lib/usageTimeline";
import { WeeklyRetroReport } from "./WeeklyRetroReport";
import { spendGroups, spendItems } from "./SpendBreakdown";
import type { UsageView } from "./retroFilters";
import { compact, costItem, costSlices, dateRange, nextSort, percentText, ringOf, roleRows, shareOf, sortRows, timeRange } from "./weeklyRetroRows";

const turn = (id: string, bot: string, task: string, cost: number | null, requests: number | null = 2): RetroTurn => ({
  id, bot_id: bot, task_ref: task, created_at: "2026-11-03T00:00:00.000Z", ended_at: null, attribution_source: "exact",
  trigger_message_id: null, candidate_task_refs: [task], linked_tasks: [task], message_kind: null, billing_mode: "subscription",
  vendor: "anthropic", cost_usd: cost, fresh_input_tokens: 10, cache_read_tokens: 90, cache_write_tokens: 5,
  output_tokens: 3, model_requests: requests, model: "claude-opus-5-6@anthropic-oauth",
});
const UNCOUNTED = { fresh_input_tokens: null, cache_read_tokens: null, cache_write_tokens: null, output_tokens: null, uncounted: 0, slot: 0 };
const NO_BOTS: UsageCharges["bots"] = { renamed: {}, deleted: [] };
const NO_CHARGES: UsageCharges = { paths: {}, background: [], deleted: [], bots: NO_BOTS };
function weekly(turns: RetroTurn[], left: RetroTurn[] = [], warnings: string[] = [], charges = NO_CHARGES): WeeklyRetro {
  const slots = timeSlots("2026-11-02T00:00:00.000Z", "2026-11-09T00:00:00.000Z", "UTC");
  const refs = [...new Set(turns.map((t) => t.task_ref!))];
  return {
    start: "2026-11-02T00:00:00.000Z", end: "2026-11-09T00:00:00.000Z",
    ...summarizeRetro(turns, turns.length + left.length, 0, new Map([["robin", ["coder"]]]), null),
    tasks: refs.map((shortId) => ({ shortId, title: `Title ${shortId}`, status: "IN_PROGRESS",
      totals: retroTotals(turns.filter((t) => t.task_ref === shortId)) })),
    timeline: usageTimeline(turns, slots),
    unattributed: retroTotals(left), warnings: [...warnings, ...RETRO_NOTES],
    spend: spendRows([...turns, ...left], charges, () => true, true), deletedBots: charges.bots.deleted,
    ...usageByBot([...turns, ...left], charges.background, slots),
  };
}
const client = new QueryClient();
after(() => client.clear()); // rendered queries leave GC timers that hold the test process open
const html = (data: WeeklyRetro, by: UsageView = "overview") => renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter>
  <WeeklyRetroReport data={data} query="from=2026-11-02&to=2026-11-08&bots=robin" by={by} />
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

test("a token total counts cache writes once, though recorded fresh input includes them", () => {
  const one = turn("1", "robin", "TASK-1", 1);
  assert.equal(tokenTotal(retroTotals([one])), 103);
  assert.equal(tokenTotal(retroTotals([{ ...one, fresh_input_tokens: null, cache_read_tokens: null }])), 3);
  assert.equal(tokenTotal(retroTotals([{ ...one, fresh_input_tokens: null, cache_read_tokens: null, output_tokens: null }])), null);
  assert.deepEqual([3723224279, 448669680, 18210, 0, null].map(compact), ["3.7B", "449M", "18.2K", "0", "—"]);
});

test("a graph keeps five slices at most, leaves out unpriced rows, and never gives a missing amount a share", () => {
  const estimates = (rows: ReturnType<typeof row>[]) => costSlices(rows.map(costItem)).map((s) => [s.label, s.share.subscription]);
  assert.deepEqual(estimates([row("a", 3), row("none", null), row("b", 1)]), [["a", 75], ["b", 25]]);
  assert.deepEqual(estimates([6, 5, 4, 3, 1, 1].map((n) => row(`r${n}`, n))), [["r6", 30], ["r5", 25], ["r4", 20], ["r3", 15], ["Other", 10]]);
  assert.equal(estimates([5, 4, 3, 2, 1].map((n) => row(`r${n}`, n))).length, 5);
  assert.deepEqual(costSlices([costItem(row("none", null))]), []);
  assert.equal(costSlices([costItem(row("a", 3))])[0].share.api, null);
  assert.equal(costItem({ ...row("TASK-1", 3), label: "Its title", task: "TASK-1" }).label, "Its title");
});

test("each kind of cost has its own ring, ranked by the larger share of either", () => {
  const slices = costSlices([
    { key: "a", label: "a", spend: { api: null, subscription: 90 } },
    { key: "b", label: "b", spend: { api: 3, subscription: 10 } }]);
  assert.deepEqual(slices.map((s) => [s.label, s.share]), [["b", { api: 100, subscription: 10 }], ["a", { api: null, subscription: 90 }]]);
  assert.equal(ringOf(slices, "subscription"), `conic-gradient(${slices[0].color} 0% 10%,${slices[1].color} 10% 100%)`);
  assert.doesNotMatch(ringOf([], "api"), /gradient/);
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
  assert.match(page, /aria-label="Title TASK-1, Subscription estimate \$2\.00, Tokens 206, Turns 2, Requests 4"/);
  assert.match(page, /aria-label="Title TASK-2, Cost not reported, Tokens 103, Turns 1, Requests 2"/);
  assert.match(page, /aria-label="Sort by Cost, descending"/);
  assert.match(page, /Unpriced turns<\/dt><dd>1</);
  assert.doesNotMatch(page, /partial|Unmeasured|Turns measured/i);
  assert.match(page, /Linked turns<\/span><b>75%/);
  assert.match(page, /\$7\.00/);
  assert.match(page, /href="\/tasks\/usage\?from=2026-11-02&amp;to=2026-11-08&amp;bots=robin&amp;taskModal=TASK-1"/);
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

test("charges and estimates are never added, one legend names them, and missing prices are said", () => {
  const paid = { ...turn("4", "wren", "TASK-1", 4), billing_mode: "metered", model: "claude-opus-5-6@anthropic-api" };
  const page = html(weekly([turn("1", "robin", "TASK-1", 2), turn("2", "robin", "TASK-1", null), paid], [], [], {
    paths: { "anthropic-api": { kind: "api", vendor: "anthropic", key_name: "Work", connected_at: "2026-11-04T00:00:00Z" },
      "openrouter-chat": { kind: "api", vendor: "openrouter", key_name: null, connected_at: null } },
    background: [{ path: "openrouter-chat", earlier_key: false, model: "small@x", bot_id: null, calls: 9, unpriced: 1, cost_usd: "0.5", ...UNCOUNTED }],
    deleted: [{ path: "openrouter-chat", earlier_key: false, model: null, calls: 2, unpriced: 0, cost_usd: "0.25", ...UNCOUNTED }],
    bots: NO_BOTS,
  }));
  assert.equal(page.match(/not actual cost through subscription/g)?.length, 1);
  assert.doesNotMatch(page, /API estimate|USD estimate|\$6\.\d\d/);
  assert.match(page, /opus-5-6<small[^>]*>1 turn unpriced</);
  assert.match(page, /Deleted chats<small[^>]*>Model not recorded</);
  assert.match(page, /\$4\.75/); // every API amount
  assert.match(page, /Anthropic · Key unknown/);
  assert.match(page, /1 background call unpriced/);
  assert.match(page, /No bot/);
});

test("opening a model lists each bot that used it, and work with no bot, with its own amount", () => {
  const used = (id: string, bot: string, cost: number) =>
    ({ ...turn(id, bot, "TASK-1", cost), billing_mode: "metered", model: "deep-1@openrouter-chat" });
  const page = html(weekly([used("1", "robin", 1.25), used("2", "robin", 1), used("3", "wren", 0.5)], [], [], {
    paths: { "openrouter-chat": { kind: "api", vendor: "openrouter", key_name: null, connected_at: null } },
    background: [{ path: "openrouter-chat", earlier_key: false, model: "deep-1@openrouter-chat", bot_id: null, job: "chat titles", calls: 9, unpriced: 0, cost_usd: "0.75", ...UNCOUNTED }],
    deleted: [], bots: NO_BOTS,
  }));
  const models = page.slice(page.indexOf('aria-label="By model"'), page.indexOf('aria-label="By account"'));
  const opened = models.slice(models.indexOf("</summary>"), models.indexOf("</details>"));
  assert.match(models, /\$3\.50/); // the row's total
  for (const own of [/robin[\s\S]*\$2\.25/i, /wren[\s\S]*\$0\.50/i, /Chat titles[\s\S]*Background[\s\S]*\$0\.75/]) assert.match(opened, own);
});

test("background work is listed by job in every view, with its bot when one is known, and adds up", () => {
  const work = ([job, bot_id, cost_usd]: [string | null, string | null, string]) =>
    ({ path: "openrouter-chat", earlier_key: false, model: "deep-1", bot_id, job, calls: 9, unpriced: 0, cost_usd, ...UNCOUNTED });
  const data = weekly([], [], [], { ...MIXED, bots: NO_BOTS, background: ([["chat titles", null, "0.5"],
    ["chat titles", "wren", "0.125"], ["dreams", null, "0.25"], [null, null, "0.0625"]] as [string | null, string | null, string][]).map(work) });
  const page = html(data, "bots");
  const panel = (name: string) => page.slice(page.indexOf(`aria-label="By ${name}"`)).split("</section>")[0];
  for (const name of ["model", "account"]) for (const own of [
    // Done for a bot and for none: one total, opening to both.
    /<summary[^>]*><span>Chat titles<\/span>[\s\S]*?18[\s\S]*?\$0\.63[\s\S]*?<\/summary>[\s\S]*?No bot recorded[\s\S]*?\$0\.50[\s\S]*?wren[\s\S]*?\$0\.13[\s\S]*?<\/details>/i, /Dreams<\/span>[\s\S]*?\$0\.25/, /Job not recorded[\s\S]*?\$0\.06/]) assert.match(panel(name), own);
  assert.match(panel("bot"), /<b>Background work<\/b><small>3 jobs · no bot recorded</);
  assert.match(panel("bot"), /Background · Chat titles/); // the one done for a bot is under that bot
  for (const name of ["model", "account"]) assert.equal(panel(name).match(/Chat titles/g)?.length, 1);
  const { bots } = spendGroups(data.spend, [], []);
  assert.deepEqual(bots.map((g) => [g.name, spendOf(g.rows).api, g.parts?.map((p) => p.name)]),
    [["Background work", 0.8125, ["Chat titles", "Dreams", "Job not recorded"]], ["wren", 0.125, undefined]]);
});

test("a model's dated versions are one line that opens to each, and a lone one keeps its name", () => {
  const used = (id: string, model: string, cost: number) =>
    ({ ...turn(id, "robin", "TASK-1", cost), billing_mode: "metered", model: `${model}@openrouter-chat` });
  const data = weekly([used("1", "flash", 1), used("2", "flash-1214", 2), used("3", "image-2-2026-04-21", 4), used("4", "qwen-256k", 0.5)], [], [], MIXED);
  const { models } = spendGroups(data.spend, [], []);
  assert.deepEqual(models.map((g) => [g.name, spendOf(g.rows).api, g.parts?.map((p) => p.name)]),
    [["image-2-2026-04-21", 4, undefined], ["flash", 3, ["flash-1214", "flash"]], ["qwen-256k", 0.5, undefined]]);
  assert.match(html(data, "models"), /<b>flash<\/b><small>2 versions</);
});

test("Ollama Cloud turns are counted apart from local ones, at no price", () => {
  const paths: UsageCharges["paths"] = { ollama: { kind: "local", vendor: "local", key_name: null, connected_at: null } };
  const own = (id: string, model: string) => ({ ...turn(id, "robin", "TASK-1", 0), billing_mode: "unknown", vendor: "local", model: `${model}@ollama` });
  const page = html(weekly([own("1", "small-8b"), own("2", "small-8b"), own("3", "big-cloud")], [], [], { ...NO_CHARGES, paths }));
  assert.match(page, /<b>Local<\/b><small>2 turns</);
  assert.match(page, /<b>Ollama Cloud<\/b><small>1 turn</);
  assert.match(page, /2 turns local · 1 turn on Ollama Cloud/);
});

const paidBy = (id: string, bot: string, cost: number | null, api: boolean): RetroTurn => ({ ...turn(id, bot, "TASK-1", cost),
  ...(api ? { billing_mode: "metered", model: "deep-1@openrouter-chat" } : {}) });
const MIXED: UsageCharges = { ...NO_CHARGES, bots: { renamed: {}, deleted: ["probe-a", "probe-b"] },
  paths: { "openrouter-chat": { kind: "api", vendor: "openrouter", key_name: null, connected_at: null } } };
const mixed = () => weekly([paidBy("1", "robin", 6, false), paidBy("2", "robin", 1, true), paidBy("3", "robin", null, true),
  paidBy("4", "probe-a", 2, false), paidBy("5", "probe-b", 3, true)], [], [], MIXED);

test("the graph shows the open view's own rows and total, and the other views stay closed", () => {
  const titles: [UsageView, string][] = [["overview", "Cost by role"], ["models", "Cost by model"], ["accounts", "Cost by account"], ["bots", "Cost by bot"]];
  for (const [by, title] of titles) {
    const page = html(mixed(), by);
    assert.deepEqual(page.match(/Cost by \w+/g), [title]);
    // Overview counts task work and the others everything, so each says which.
    assert.deepEqual(page.replace(/Tokens here count all.*?<\/p>/s, "").match(/Task work only|All usage|Task tokens|Task activity/g),
      by === "overview" ? ["Task work only", "Task work only"] : ["All usage", "Task tokens", "Task activity", ...(by === "bots" ? [] : ["Task tokens", "Task tokens", "Task tokens"])]);
    // On Bots, the graph is of everything the bots did.
    assert.equal(page.includes("All tokens by day"), by === "bots");
    const open = ["model", "account", "bot"].filter((name) => page.includes(`<div><section class="panel" aria-label="By ${name}"`));
    assert.deepEqual(open, by === "overview" ? ["model", "account", "bot"].filter(() => false) : [by.slice(0, -1)]);
  }
});

test("every view's rows add up to the same amounts, each kind apart", () => {
  const data = mixed();
  const groups = spendGroups(data.spend, data.deletedBots, []);
  for (const view of ["models", "accounts", "bots"] as const) {
    const items = spendItems(groups[view]);
    assert.deepEqual([items.reduce((n, i) => n + (i.spend.api ?? 0), 0), items.reduce((n, i) => n + (i.spend.subscription ?? 0), 0)], [4, 8], view);
  }
  assert.deepEqual(spendOf(data.spend), { api: 4, subscription: 8 });
});

test("bots that no longer exist are one row that opens to each of them", () => {
  const data = mixed();
  const { bots } = spendGroups(data.spend, data.deletedBots, []);
  assert.deepEqual(bots.map((g) => [g.name, g.parts?.map((b) => b.name)]), [["Deleted bots", ["probe-b", "probe-a"]], ["robin", undefined]]);
  const page = html(data, "bots");
  assert.match(page, /<b>Deleted bots<\/b><small>2 bots<\/small>/);
});

test("an opened row says each line's turns, unpriced turns and share of that row's own kind of cost", () => {
  const page = html(mixed(), "bots");
  const robin = page.slice(page.lastIndexOf("<details", page.lastIndexOf("robin", page.indexOf("Includes background work"))));
  const [api, subscription] = ["API charges", "subscription estimates"].map((kind) =>
    robin.split('class="item"').find((line) => line.includes(kind))!);
  assert.match(api, />2<span[^>]*> turns<\/span><small>1 unpriced<\/small>.*?100%.*?\$1\.00/);
  assert.match(subscription, />1<span[^>]*> turn<\/span><\/span>.*?100%.*?\$6\.00/);
});

test("each row and opened line has a column for its tokens and each kind of them, and says what wasn't counted", () => {
  const bare = { ...paidBy("3", "robin", 1, true), ...UNCOUNTED };
  const data = weekly([paidBy("1", "robin", 6, false), paidBy("2", "robin", 1, true), bare, { ...bare, id: "4", bot_id: "wren" }], [], [], MIXED);
  const page = html(data, "bots");
  const bots = page.slice(page.indexOf('aria-label="By bot"')).split("</section>")[0];
  const [robin, wren] = ["robin", "wren"].map((name) => bots.slice(bots.indexOf(`>${name}<`)).split("</details>")[0]);
  const cells = (part: string) => [...part.matchAll(/title="([^"]*?)(?: tokens)?" class="tokens/g)].map((m) => m[1]);
  assert.deepEqual(cells(robin.split("</summary>")[0]), ["Total: 206", "Cache reads: 180", "Cache writes: 10", "Fresh input: 10", "Output: 6"]);
  assert.match(robin, /1 turn without full token counts/);
  assert.equal(cells(robin).filter((cell) => cell === "Total: 103").length, 2);
  assert.deepEqual(new Set(cells(wren).map((cell) => cell.split(": ")[1])), new Set(["none reported"]));
  for (const name of ["Total", "Cache reads", "Cache writes", "Fresh input", "Output"]) assert.match(bots, new RegExp(`aria-label="Sort by ${name}"`));
  assert.doesNotMatch(bots, /tokens by day/i); // the one graph is above the table
});

test("a 24-hour range shows both times and the time zone", () => {
  assert.equal(timeRange("2026-12-28T23:50:00Z", "2026-12-29T23:50:00Z", "America/New_York").replaceAll("\u202f", " "),
    "Dec 28, 6:50 PM – Dec 29, 6:50 PM EST");
});
