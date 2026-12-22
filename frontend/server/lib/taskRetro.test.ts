import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import type { QuotaRead } from "../../src/lib/taskRetro";

const task = { id: "cmfixture", shortId: "TASK-1", title: "Fixture", status: "COMPLETED", createdAt: new Date("2026-11-01Z") };
const turn = { id: "t1", bot_id: "worker", task_ref: "cmfixture", created_at: "2026-11-03T00:00:00.000Z",
  ended_at: null, attribution_source: "association", trigger_message_id: "trigger",
  candidate_task_refs: ["cmfixture", "TASK-1"], linked_tasks: ["TASK-1"], cost_usd: "1",
  fresh_input_tokens: null, cache_read_tokens: null, cache_write_tokens: null, output_tokens: null,
  model_requests: null, message_kind: null, billing_mode: "subscription", vendor: "anthropic" };
let loader: typeof import("./taskRetro");
let linkQuery: unknown;
const linkQueries: Array<{ where: { triggerMessageId?: { in: string[] }; linkedAt?: unknown;
  taskSession: { taskId?: string; botId: { in: string[] } } } }> = [];
let body: Record<string, unknown>;
let links: unknown[] = [];
let response = { turns: [turn, turn], truncated: false, claude_quota: null as QuotaRead | null,
  messages: [{ id: "d", task_ref: "cmfixture" }], messages_truncated: false };
before(async () => {
  mock.module("./prisma", { namedExports: { prisma: {
    agentTask: { findUnique: async () => task, findMany: async () => [task] },
    agentTaskTurn: { findMany: async (query: typeof linkQueries[number]) => {
      linkQuery = query; linkQueries.push(query); return links;
    } },
    agentActivity: { findMany: async () => [] },
    agentTaskReview: { findMany: async () => [] },
  } } });
  mock.module("./botInfo", { namedExports: { listBots: async () => [
    { slug: "worker", tags: ["coder"] }, { slug: "private-fixture", tags: ["private"] }, { slug: "unknown", tags: null },
  ] } });
  mock.module("./llmUrl", { namedExports: { resolveLlmUrl: async () => "http://llm.test" } });
  mock.method(globalThis, "fetch", async (_url: unknown, options: RequestInit) => {
    body = JSON.parse(String(options.body)); return Response.json(response);
  });
  loader = await import("./taskRetro");
});
test("loader canonicalizes CUID aliases, deduplicates turns, excludes private and unknown bots before DB read", async () => {
  const retro = await loader.loadTaskRetro("TASK-1", "person");
  assert.equal(retro.totals.turns, 1);
  assert.equal(retro.totals.metrics.cost_usd.value, 1);
  assert.equal(retro.process.messages, 1);
  assert.equal(retro.process.completedAt, null);
  assert.deepEqual(body.task_refs, ["cmfixture", "TASK-1"]);
  const query = linkQuery as { where: { taskSession: { userId: string; botId: { in: string[] } } } };
  assert.equal(query.where.taskSession.userId, "person");
  assert.deepEqual(query.where.taskSession.botId.in, ["worker"]);
  assert.equal(linkQueries[0].where.taskSession.taskId, "cmfixture");
  assert.deepEqual(linkQueries[1].where.triggerMessageId, { in: ["trigger"] });
  assert.equal(linkQueries[1].where.taskSession.taskId, undefined);
  assert.equal(JSON.stringify(retro).includes("trigger"), false);
});
test("same-trigger conflicting links are sent together; mismatched identity ownership is discarded", async () => {
  links = [
    { triggerMessageId: "trigger", taskSession: { botId: "worker", identity: { botId: "worker" }, task } },
    { triggerMessageId: "trigger", taskSession: { botId: "worker", identity: { botId: "worker" }, task: { id: "cmsecond", shortId: "TASK-2" } } },
    { triggerMessageId: "bad", taskSession: { botId: "worker", identity: { botId: "wrong" }, task } },
  ];
  await loader.loadTaskRetro("TASK-1", "person");
  assert.deepEqual(body.links, [
    { bot_id: "worker", trigger_message_id: "trigger", task_ref: "TASK-1" },
    { bot_id: "worker", trigger_message_id: "trigger", task_ref: "TASK-2" },
  ]);
});
test("weekly request filters work-performed dates, not task completion status", async () => {
  links = [];
  linkQueries.length = 0;
  response = { ...response, turns: [{ ...turn, task_ref: "TASK-1" }] };
  const retro = await loader.loadWeeklyRetro("person", "2026-11-02T00:00:00.000Z", "2026-11-09T00:00:00.000Z");
  assert.equal(body.start, "2026-11-02T00:00:00.000Z");
  assert.equal(body.end, "2026-11-09T00:00:00.000Z");
  assert.equal(body.task_refs, undefined);
  assert.equal(retro.tasks.length, 1);
  assert.equal(retro.totals.turns, 1);
  assert.equal(linkQueries.length, 1);
  assert.deepEqual(linkQueries[0].where.triggerMessageId, { in: ["trigger"] });
  assert.equal(linkQueries[0].where.taskSession.taskId, undefined);
  assert.equal(linkQueries[0].where.linkedAt, undefined);
});
test("weekly quota excludes unknown task refs while retaining their spend in the fleet denominator", async () => {
  response = { ...response, claude_quota: {
    start: 1793491200, end: 1794096000, fetched_at: 1793750400, utilization_pct: 60, truncated: false,
    turns: [{ ...turn, cost_usd: "10" }, { ...turn, id: "unknown", task_ref: "TASK-99999", cost_usd: "90" }],
  } };
  const retro = await loader.loadWeeklyRetro("person", "2026-11-02T00:00:00.000Z", "2026-11-09T00:00:00.000Z");
  assert.equal(retro.quota.estimatedPct, 6);
});
test("a range over 7 days is read in slices of at most 7 days and merged", async () => {
  links = [];
  const seen: Array<{ start: string; end: string; include_quota?: boolean }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: unknown, options: RequestInit) => {
    const request = JSON.parse(String(options.body));
    seen.push(request);
    // The real endpoint refuses more than 7 days.
    if (Date.parse(request.end) - Date.parse(request.start) > 7 * 86_400_000) return new Response("{}", { status: 422 });
    return Response.json({ ...response, truncated: false, claude_quota: null, messages: [],
      turns: [{ ...turn, id: request.start, created_at: request.start, task_ref: "TASK-1" }] });
  }) as typeof fetch;
  try {
    const retro = await loader.loadWeeklyRetro("person", "2026-11-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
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
  assert.deepEqual(slices.map((s) => s.include_quota), [undefined, false, false, false, false]);
});
