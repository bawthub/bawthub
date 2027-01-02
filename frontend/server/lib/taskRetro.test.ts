import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import type { QuotaRead } from "../../src/lib/taskRetro";
import { pointTotal } from "../../src/lib/usageTimeline";

const task = { id: "cmfixture", shortId: "TASK-1", title: "Fixture", status: "COMPLETED", createdAt: new Date("2026-11-01Z") };
const turn = { id: "t1", bot_id: "worker", task_ref: "cmfixture", created_at: "2026-11-03T00:00:00.000Z",
  ended_at: null, attribution_source: "association", trigger_message_id: "trigger",
  candidate_task_refs: ["cmfixture", "TASK-1"], linked_tasks: ["TASK-1"], cost_usd: "1",
  fresh_input_tokens: null, cache_read_tokens: null, cache_write_tokens: null, output_tokens: null,
  model_requests: null, message_kind: null, billing_mode: "subscription", vendor: "anthropic", model: "m@anthropic-oauth" };
const charges = { paths: {}, background: [] as unknown[], deleted: [],
  bots: { renamed: {} as Record<string, string>, deleted: [] as string[] } };
let loader: typeof import("./taskRetro");
const linkQueries: Array<{ where: { triggerMessageId?: { in: string[] }; linkedAt?: unknown;
  taskSession?: { taskId?: string } } }> = [];
let body: Record<string, unknown>;
let reads = 0;
let edges: string[] = [];
let links: unknown[] = [];
let response = { turns: [turn, turn], truncated: false, claude_quota: null as QuotaRead | null,
  messages: [{ id: "d", task_ref: "cmfixture" }], messages_truncated: false };
before(async () => {
  mock.module("./prisma", { namedExports: { prisma: {
    agentTask: { findUnique: async () => task, findMany: async () => [task] },
    agentTaskTurn: { findMany: async (query: typeof linkQueries[number]) => {
      linkQueries.push(query); return links;
    } },
    agentActivity: { findMany: async () => [] },
    agentTaskReview: { findMany: async () => [] },
  } } });
  mock.module("./botInfo", { namedExports: { listBots: async () => [
    { slug: "worker", tags: ["coder"] }, { slug: "private-fixture", tags: ["private"] }, { slug: "unknown", tags: null },
  ] } });
  mock.module("./llmUrl", { namedExports: { resolveLlmUrl: async () => "http://llm.test" } });
  mock.method(globalThis, "fetch", async (url: unknown, options: RequestInit) => {
    if (String(url).includes("/v1/usage/charges?")) {
      edges = new URL(String(url)).searchParams.getAll("edge");
      return Response.json(charges);
    }
    reads += 1; body = JSON.parse(String(options.body)); return Response.json(response);
  });
  loader = await import("./taskRetro");
});
test("a week's usage covers private, untagged and deleted bots, and charges that name no bot", async () => {
  const before = response;
  const bots = ["worker", "private-fixture", "unknown", "deleted-fixture"];
  response = { ...response, turns: bots.map((bot_id) => ({ ...turn, id: bot_id, bot_id })) };
  charges.background = [{ path: null, earlier_key: false, model: "m", bot_id: null, calls: 2, unpriced: 0, cost_usd: "3", fresh_input_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 2, uncounted: 0, slot: 6 }];
  try {
    const retro = await loader.loadWeeklyRetro("2026-11-02T00:00:00.000Z", "2026-11-09T00:00:00.000Z");
    assert.deepEqual(retro.spend.map((r) => [r.bot, r.turns, r.cost]), [...bots.map((bot) => [bot, 1, 1]), [null, 2, 3]]);
    assert.deepEqual(retro.byBot.map((b) => b.key), bots);
    assert.deepEqual([edges.length, edges[0], edges[6]], [7, "2026-11-02T00:00:00.000Z", "2026-11-08T00:00:00.000Z"]);
    assert.deepEqual(retro.usage.points.map(pointTotal), [0, null, 0, 0, 0, 0, 7]);
  } finally { response = before; charges.background = []; linkQueries.length = 0; }
});
test("a renamed bot's old and new names are one bot, in totals, roles and filters, and deleted bots are named", async () => {
  const before = response;
  response = { ...response, turns: [turn, { ...turn, id: "old", bot_id: "old-worker" }, { ...turn, id: "gone", bot_id: "constructor" }] };
  charges.background = [{ path: null, earlier_key: false, model: "m", bot_id: "old-worker", calls: 2, unpriced: 0, cost_usd: "3", fresh_input_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0, output_tokens: 2, uncounted: 0, slot: 6 }];
  // A bot may be named like something every object has; it still wasn't renamed.
  charges.bots = { renamed: { "old-worker": "worker" }, deleted: ["constructor"] };
  try {
    const week = ["2026-11-02T00:00:00.000Z", "2026-11-09T00:00:00.000Z"] as const;
    const retro = await loader.loadWeeklyRetro(...week);
    assert.deepEqual(retro.byBot.map((b) => [b.key, b.totals.turns]), [["worker", 2], ["constructor", 1]]);
    assert.deepEqual(retro.spend.map((r) => [r.bot, r.turns, r.cost]), [["worker", 2, 2], ["constructor", 1, 1], ["worker", 2, 3]]);
    assert.deepEqual(retro.deletedBots, ["constructor"]);
    assert.deepEqual(retro.botTokens.worker.map((tokens) => pointTotal({ tokens })), [0, null, 0, 0, 0, 0, 7]);
    for (const filter of [{ bots: ["worker"], roles: [] }, { bots: ["old-worker"], roles: [] }, { bots: [], roles: ["coder"] }]) {
      const own = await loader.loadWeeklyRetro(...week, filter);
      assert.equal(own.spend.reduce((n, r) => n + r.cost!, 0), 5, JSON.stringify(filter));
    }
  } finally {
    response = before; charges.background = []; charges.bots = { renamed: {}, deleted: [] }; linkQueries.length = 0;
  }
});
test("loader canonicalizes CUID aliases and deduplicates turns, whoever the user or bot is", async () => {
  const retro = await loader.loadTaskRetro("TASK-1");
  assert.equal(retro.totals.turns, 1);
  assert.equal(retro.totals.metrics.cost_usd.value, 1);
  assert.equal(retro.process.messages, 1);
  assert.equal(retro.process.completedAt, null);
  assert.deepEqual(body.task_refs, ["cmfixture", "TASK-1"]);
  assert.equal("user_id" in body, false);
  assert.deepEqual(linkQueries.map((q) => q.where), [
    { taskSession: { taskId: "cmfixture" } }, { triggerMessageId: { in: ["trigger"] } }]);
  assert.equal(JSON.stringify(retro).includes("trigger"), false);
});
test("same-trigger conflicting links leave a turn unassigned after one read; mismatched identity ownership is discarded", async () => {
  links = [
    { triggerMessageId: "trigger", taskSession: { botId: "worker", identity: { botId: "worker" }, task } },
    { triggerMessageId: "trigger", taskSession: { botId: "worker", identity: { botId: "worker" }, task: { id: "cmsecond", shortId: "TASK-2" } } },
    { triggerMessageId: "bad", taskSession: { botId: "worker", identity: { botId: "wrong" }, task } },
  ];
  const before = reads;
  response = { ...response, turns: [{ ...turn, attribution_source: "delivery" }] };
  const retro = await loader.loadTaskRetro("TASK-1");
  assert.equal(reads - before, 1);
  assert.equal(retro.totals.turns, 0);
  assert.equal(retro.attribution.candidates, 1);
  assert.deepEqual(body.links, [
    { bot_id: "worker", trigger_message_id: "trigger", task_ref: "TASK-1" },
    { bot_id: "worker", trigger_message_id: "trigger", task_ref: "TASK-2" },
  ]);
});
test("weekly request filters work-performed dates, not task completion status", async () => {
  links = [];
  linkQueries.length = 0;
  response = { ...response, turns: [{ ...turn, task_ref: "TASK-1" }] };
  const retro = await loader.loadWeeklyRetro("2026-11-02T00:00:00.000Z", "2026-11-09T00:00:00.000Z");
  assert.equal(body.start, "2026-11-02T00:00:00.000Z");
  assert.equal(body.end, "2026-11-09T00:00:00.000Z");
  assert.equal(body.task_refs, undefined);
  assert.equal(retro.tasks.length, 1);
  assert.equal(retro.totals.turns, 1);
  assert.equal(linkQueries.length, 1);
  assert.deepEqual(linkQueries[0].where.triggerMessageId, { in: ["trigger"] });
  assert.equal(linkQueries[0].where.taskSession, undefined);
  assert.equal(linkQueries[0].where.linkedAt, undefined);
});
test("weekly quota excludes unknown task refs while retaining their spend in the fleet denominator", async () => {
  response = { ...response, claude_quota: {
    start: 1793491200, end: 1794096000, fetched_at: 1793750400, utilization_pct: 60, truncated: false,
    access_path: "anthropic-oauth", fleet: { turns: 2, priced_turns: 2, cost_usd: "100" },
  }, turns: [{ ...turn, cost_usd: "10" }, { ...turn, id: "unknown", task_ref: "TASK-99999", cost_usd: "90" }] };
  const retro = await loader.loadWeeklyRetro("2026-11-02T00:00:00.000Z", "2026-11-09T00:00:00.000Z");
  assert.equal(retro.quota.estimatedPct, 6);
});
test("a capped read hides the quota estimate only when it reaches into the quota week", async () => {
  links = [];
  const quota: QuotaRead = { start: 1793491200, end: 1794096000, fetched_at: 1793750400, utilization_pct: 60,
    truncated: false, access_path: "anthropic-oauth", fleet: { turns: 2, priced_turns: 2, cost_usd: "100" } };
  let capped = "";
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, options: RequestInit) => {
    if (String(url).includes("/v1/usage/charges?")) return Response.json(charges);
    const request = JSON.parse(String(options.body));
    const own = !request.start || Date.parse(request.start) <= Date.parse(turn.created_at)
      && Date.parse(request.end) > Date.parse(turn.created_at);
    return Response.json({ messages: [], messages_truncated: false,
      truncated: request.start ? Date.parse(request.start) <= Date.parse(capped) && Date.parse(request.end) > Date.parse(capped)
        : capped === "task",
      claude_quota: request.include_quota ? quota : null, turns: own ? [{ ...turn, cost_usd: "10" }] : [] });
  }) as typeof fetch;
  try {
    // One hour is over the cap, so its slice is halved down to it; the quota week so far is Nov 1-4.
    const weekly = async () => (await loader.loadWeeklyRetro(
      "2026-10-20T00:00:00.000Z", "2026-11-12T00:00:00.000Z")).quota.estimatedPct;
    assert.equal(await weekly(), 6);
    for (const [hour, expected] of [["2026-10-20", 6], ["2026-10-31", 6], ["2026-11-02", null], ["2026-11-03", null], ["2026-11-10", 6]] as const) {
      capped = hour;
      assert.equal(await weekly(), expected, hour);
    }
    capped = "";
    assert.equal((await loader.loadTaskRetro("TASK-1")).quota.estimatedPct, 6);
    capped = "task";
    assert.equal((await loader.loadTaskRetro("TASK-1")).quota.estimatedPct, null);
  } finally { globalThis.fetch = original; }
});
test("a week with more turns than one read returns is read in parts, and every turn is counted", async () => {
  links = [];
  const cap = 20;
  const all = Array.from({ length: 48 }, (_, i) => ({ ...turn, id: `t${i}`, bot_id: i % 2 ? "worker" : "private-fixture",
    created_at: new Date(Date.parse("2026-11-02T00:00:00Z") + i * 3.5 * 3_600_000).toISOString() }));
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, options: RequestInit) => {
    if (String(url).includes("/v1/usage/charges?")) return Response.json(charges);
    const { start, end } = JSON.parse(String(options.body));
    const own = all.filter((t) => t.created_at >= start && t.created_at < end);
    return Response.json({ messages: [], messages_truncated: false, claude_quota: null,
      truncated: own.length > cap, turns: own.slice(0, cap) });
  }) as typeof fetch;
  try {
    const retro = await loader.loadWeeklyRetro("2026-11-02T00:00:00.000Z", "2026-11-09T00:00:00.000Z");
    assert.equal(retro.spend.reduce((n, row) => n + row.turns, 0), 48);
    assert.equal(retro.warnings.some((w) => w.includes("20,000 turns")), false);
  } finally { globalThis.fetch = original; }
});
test("a range over 7 days is read in slices of at most 7 days and merged", async () => {
  links = [];
  const seen: Array<{ start: string; end: string; include_quota?: boolean | "totals" }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, options: RequestInit) => {
    if (String(url).includes("/v1/usage/charges?")) return Response.json(charges);
    const request = JSON.parse(String(options.body));
    seen.push(request);
    // The real endpoint refuses more than 7 days.
    if (Date.parse(request.end) - Date.parse(request.start) > 7 * 86_400_000) return new Response("{}", { status: 422 });
    return Response.json({ ...response, truncated: false, claude_quota: null, messages: [],
      turns: [{ ...turn, id: request.start, created_at: request.start, task_ref: "TASK-1" }] });
  }) as typeof fetch;
  try {
    const retro = await loader.loadWeeklyRetro("2026-11-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
    assert.equal(retro.start, "2026-11-01T00:00:00.000Z");
    assert.equal(retro.end, "2026-12-01T00:00:00.000Z");
    assert.equal(retro.totals.turns, 5);
    assert.equal(retro.totals.metrics.cost_usd.value, 5);
    assert.equal(retro.tasks[0].totals.turns, 5);
  } finally { globalThis.fetch = original; }
  const slices = seen.sort((a, b) => a.start.localeCompare(b.start));
  assert.deepEqual(slices.map((s) => s.start.slice(0, 10)),
    ["2026-11-01", "2026-11-08", "2026-11-15", "2026-11-22", "2026-11-29"]);
  assert.equal(slices[4].end, "2026-12-01T00:00:00.000Z");
  for (let i = 1; i < slices.length; i += 1) assert.equal(slices[i].start, slices[i - 1].end);
  // The quota week does not depend on the range, so it is read once.
  assert.deepEqual(slices.map((s) => s.include_quota), [false, false, false, false, "totals"]);
});
