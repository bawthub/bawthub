import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";
import type { DispatchTaskOutcome } from "./taskDispatchService";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let gt: typeof import("./googleTasksImport");
const published: string[][] = [];

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("gtasks");
  process.env.DATABASE_URL = db.url;
  mock.module("./taskWrites/publish", {
    namedExports: {
      publishTaskChanged: async (ids: ReadonlySet<string>) => {
        if (ids.size) published.push([...ids]);
      },
    },
  });
  ({ prisma } = await import("./prisma"));
  gt = await import("./googleTasksImport");
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

let n = 0;
let SUBJECT = "";
let LIST = "";
beforeEach(() => { n++; SUBJECT = `subject-${n}`; LIST = `list-${n}`; });

const item = (id: string, over: Record<string, unknown> = {}) => ({
  id, title: `Task ${id}`, notes: "", status: "needsAction", updated: "2026-11-18T10:00:00.000Z",
  webViewLink: `https://tasks.example.com/${id}`, ...over,
});

async function setup(config: Parameters<typeof gt.configureSource>[2] = {}) {
  await gt.recordConnection(SUBJECT);
  const source = await gt.configureSource(SUBJECT, LIST, { title: "Inbox", enabled: true, ...config });
  return source.id;
}

/** By default llm-bawt answers every new import with "use the list default", as for an unaddressed task. */
async function run(sourceId: string, pages: Array<ReturnType<typeof item>[]>, now = new Date(), opts: { route?: boolean } = {}) {
  const start = await gt.startRun(sourceId, now);
  assert.ok(start.ok, `run should start: ${JSON.stringify(start)}`);
  const results = [];
  for (let i = 0; i < pages.length; i++) {
    const res = await gt.ingestPage({ ...start.fence, tasks: pages[i], nextPageToken: i < pages.length - 1 ? `p${i + 1}` : null }, now);
    results.push(res);
    if (res.ok && opts.route !== false) for (const r of res.toRoute) await gt.applyRoute(r.linkId, { reason: "no clear target" });
  }
  return { start, results };
}

const links = (sourceId: string) => prisma.googleTaskLink.findMany({ where: { sourceId }, orderBy: { googleTaskId: "asc" } });
const BOT = () => `worker-${n}`;
const deliver = () => ({ userId: "test-user", mode: "DELIVER" as const, deliveryBotId: BOT() });
const okDispatch = (calls: string[]) => async (input: { taskId: string; claimId?: string }): Promise<DispatchTaskOutcome> => {
  calls.push(`${input.taskId}:${input.claimId}`);
  return { status: "queued", sessionId: "s", triggerMessageId: input.claimId ?? null, deliveryId: "d" };
};

test("a populated first connection baselines everything and creates no task", { skip }, async () => {
  const sourceId = await setup(deliver());
  const { start, results } = await run(sourceId, [[item("a"), item("b")], [item("c")]]);
  assert.ok(start.ok && start.baseline);
  assert.deepEqual(results.map((r) => r.ok && r.baselined), [2, 1]);
  const rows = await links(sourceId);
  assert.deepEqual(rows.map((l) => [l.origin, l.taskId, l.dispatchState]), [["BASELINE", null, null], ["BASELINE", null, null], ["BASELINE", null, null]]);
  const source = await prisma.googleTasksSource.findUniqueOrThrow({ where: { id: sourceId } });
  assert.ok(source.baselineAt && source.watermark && !source.runId && !source.pageCursor);
});

test("edits to baselined tasks never import or dispatch", { skip }, async () => {
  const sourceId = await setup(deliver());
  await run(sourceId, [[item("a")]]);
  const second = await run(sourceId, [[item("a", { title: "edited", updated: "2026-11-18T11:00:00.000Z" }), item("a2")]]);
  assert.ok(second.start.ok && !second.start.baseline);
  const reopen = await run(sourceId, [[item("a", { status: "completed", updated: "2026-11-18T12:00:00.000Z" })]]);
  assert.ok(reopen.results[0].ok);
  const [a, a2] = await links(sourceId);
  assert.equal(a.origin, "BASELINE");
  assert.equal(a.taskId, null);
  assert.equal(a.dispatchState, null);
  assert.equal(a2.origin, "NEW");
  assert.ok(a2.taskId);
  assert.equal(a2.dispatchState, "PENDING");
});

test("the watermark is the run start minus skew, set only after the last page; a long scan cannot skip edits", { skip }, async () => {
  const sourceId = await setup();
  const t0 = new Date("2026-11-18T10:00:00Z");
  const start = await gt.startRun(sourceId, t0);
  assert.ok(start.ok);
  const p1 = await gt.ingestPage({ ...start.fence, tasks: [item("a")], nextPageToken: "p1" }, new Date(t0.getTime() + 5 * 60_000));
  assert.ok(p1.ok && !p1.final);
  let source = await prisma.googleTasksSource.findUniqueOrThrow({ where: { id: sourceId } });
  assert.equal(source.watermark, null);
  assert.equal(source.pageCursor, "p1");
  await gt.ingestPage({ ...start.fence, tasks: [item("b")], nextPageToken: null }, new Date(t0.getTime() + 9 * 60_000));
  source = await prisma.googleTasksSource.findUniqueOrThrow({ where: { id: sourceId } });
  assert.equal(source.watermark?.getTime(), t0.getTime() - gt.WATERMARK_SKEW_MS);
  assert.equal(source.baselineAt?.getTime(), t0.getTime());
  const next = await gt.startRun(sourceId, new Date(t0.getTime() + 10 * 60_000));
  assert.ok(next.ok && next.updatedMin === new Date(t0.getTime() - gt.WATERMARK_SKEW_MS).toISOString());
});

test("a task created during initial pagination is imported and published once", { skip }, async () => {
  published.length = 0;
  const sourceId = await setup();
  await run(sourceId, [[item("a")], [item("late")]]); // seen in scan: baseline
  // Next incremental run re-sees both. Routing is left pending so `published`
  // holds only the import's publish (applying a route publishes the card again).
  await run(sourceId, [[item("late"), item("later")]], new Date(), { route: false });
  const rows = await links(sourceId);
  assert.deepEqual(rows.map((l) => [l.googleTaskId, l.origin, !!l.taskId]), [["a", "BASELINE", false], ["late", "BASELINE", false], ["later", "NEW", true]]);
  assert.equal(await prisma.agentTask.count({ where: { googleTaskLink: { is: { sourceId } } } }), 1);
  const imported = rows.find(({ googleTaskId }) => googleTaskId === "later");
  assert.ok(imported?.taskId);
  assert.deepEqual(published, [[imported.taskId]], "only the new committed task is published");
});

test("manual and scheduled sync share one run lease", { skip }, async () => {
  const sourceId = await setup();
  const [a, b] = await Promise.all([gt.startRun(sourceId), gt.startRun(sourceId)]);
  assert.equal([a, b].filter((r) => r.ok).length, 1);
  assert.ok([a, b].some((r) => !r.ok && r.reason === "busy"));
  // An expired lease can be taken over, and the old run's pages are then stale.
  const winner = (a.ok ? a : b) as Extract<typeof a, { ok: true }>;
  const later = await gt.startRun(sourceId, new Date(Date.now() + gt.RUN_LEASE_MS + 1000));
  assert.ok(later.ok);
  const stale = await gt.ingestPage({ ...winner.fence, tasks: [item("x")], nextPageToken: null });
  assert.deepEqual(stale, { ok: false, reason: "stale" });
});

test("a failed pagination resumes from the cursor with its original start", { skip }, async () => {
  const sourceId = await setup();
  const t0 = new Date("2026-11-18T10:00:00Z");
  const first = await gt.startRun(sourceId, t0);
  assert.ok(first.ok);
  await gt.ingestPage({ ...first.fence, tasks: [item("a")], nextPageToken: "p1" }, t0);
  // The fetcher dies; the lease expires; a new run resumes.
  const resumed = await gt.startRun(sourceId, new Date(t0.getTime() + gt.RUN_LEASE_MS + 1000));
  assert.ok(resumed.ok && resumed.pageToken === "p1" && resumed.baseline);
  await gt.ingestPage({ ...resumed.fence, tasks: [item("b")], nextPageToken: null });
  const source = await prisma.googleTasksSource.findUniqueOrThrow({ where: { id: sourceId } });
  assert.equal(source.watermark?.getTime(), t0.getTime() - gt.WATERMARK_SKEW_MS);
  assert.deepEqual((await links(sourceId)).map((l) => l.origin), ["BASELINE", "BASELINE"]);
});

test("an old page after disconnect, pause, list disable or account switch changes nothing", { skip }, async () => {
  for (const fence of ["disconnect", "pause", "edit", "switch"] as const) {
    SUBJECT = `fence-${fence}-${n}`; LIST = `fence-list-${fence}-${n}`;
    const sourceId = await setup();
    await run(sourceId, [[item("base")]]);
    const start = await gt.startRun(sourceId);
    assert.ok(start.ok);
    if (fence === "disconnect") await gt.recordConnection(null);
    if (fence === "pause") await gt.configureSource(SUBJECT, LIST, { enabled: false });
    if (fence === "edit") await gt.configureSource(SUBJECT, LIST, { projectId: null });
    if (fence === "switch") await gt.recordConnection(`other-${SUBJECT}`);
    const res = await gt.ingestPage({ ...start.fence, tasks: [item("new")], nextPageToken: null });
    assert.deepEqual(res, { ok: false, reason: "stale" }, fence);
    assert.equal((await links(sourceId)).length, 1, fence);
  }
});

test("a crash inside the page transaction leaves nothing; the retry imports once", { skip }, async () => {
  const sourceId = await setup(deliver());
  await run(sourceId, [[]]);
  const start = await gt.startRun(sourceId);
  assert.ok(start.ok);
  // A malformed second item makes the transaction throw after the first task was created.
  await assert.rejects(gt.ingestPage({ ...start.fence, tasks: [item("ok"), item("bad", { title: { not: "a string" } })], nextPageToken: null }));
  assert.equal((await links(sourceId)).length, 0);
  assert.equal(await prisma.agentTask.count({ where: { title: "Task ok" } }), 0);
  const retry = await gt.ingestPage({ ...start.fence, tasks: [item("ok")], nextPageToken: null });
  assert.ok(retry.ok && retry.created === 1 && retry.toRoute.length === 1);
  await gt.applyRoute(retry.toRoute[0].linkId, { reason: "no clear target" });
  const again = await run(sourceId, [[item("ok")]]);
  assert.ok(again.results[0].ok && again.results[0].created === 0);
  const [link] = await links(sourceId);
  assert.equal(link.dispatchState, "PENDING");
  assert.ok(link.triggerId && link.taskId);
});

test("post-commit dispatch uses the stored trigger and runs once", { skip }, async () => {
  const sourceId = await setup(deliver());
  await run(sourceId, [[]]);
  await run(sourceId, [[item("go")]]);
  const calls: string[] = [];
  const deps = { dispatch: okDispatch(calls) as never, botEligible: async () => true };
  const [first, second] = await Promise.all([gt.deliverPendingDispatches(sourceId, deps), gt.deliverPendingDispatches(sourceId, deps)]);
  assert.equal(calls.length, 1);
  const [link] = await links(sourceId);
  assert.equal(calls[0], `${link.taskId}:${link.triggerId}`);
  assert.equal(link.dispatchState, "SENT");
  const task = await prisma.agentTask.findUniqueOrThrow({ where: { id: link.taskId! } });
  assert.equal(task.dispatchClaimId, link.triggerId);
  assert.equal(task.agentBotId, BOT());
  assert.ok([...first, ...second].some((r) => r.state === "SENT"));
});

test("an unknown dispatch outcome is reconciled by lookup, never resent", { skip }, async () => {
  const sourceId = await setup(deliver());
  await run(sourceId, [[]]);
  await run(sourceId, [[item("u")]]);
  const calls: string[] = [];
  const uncertain = async (input: { taskId: string; claimId?: string }): Promise<DispatchTaskOutcome> => {
    calls.push(input.taskId);
    return { status: "uncertain", sessionId: null, triggerMessageId: input.claimId ?? null };
  };
  await gt.deliverPendingDispatches(sourceId, { dispatch: uncertain as never, botEligible: async () => true });
  let [link] = await links(sourceId);
  assert.equal(link.dispatchState, "CLAIMED");
  // Lookup finds nothing yet: stays CLAIMED, no resend.
  await gt.deliverPendingDispatches(sourceId, { dispatch: uncertain as never, reconcile: async () => null, botEligible: async () => true });
  assert.equal(calls.length, 1);
  [link] = await links(sourceId);
  assert.equal(link.dispatchState, "CLAIMED");
  // Lookup proves the delivery by the stored trigger.
  await gt.deliverPendingDispatches(sourceId, {
    dispatch: uncertain as never, botEligible: async () => true,
    reconcile: async () => ({ triggerMessageId: link.triggerId!, deliveryId: "d", botId: BOT(), userId: "test-user", status: "queued" }) as never,
  });
  assert.equal(calls.length, 1);
  [link] = await links(sourceId);
  assert.equal(link.dispatchState, "SENT");
});

test("a crash after the claim commits leaves CLAIMED for recovery, never a fresh send", { skip }, async () => {
  const sourceId = await setup(deliver());
  await run(sourceId, [[]]);
  await run(sourceId, [[item("c")]]);
  await gt.deliverPendingDispatches(sourceId, { dispatch: (async () => { throw new Error("process died"); }) as never, botEligible: async () => true });
  const calls: string[] = [];
  await gt.deliverPendingDispatches(sourceId, { dispatch: okDispatch(calls) as never, reconcile: async () => null, botEligible: async () => true });
  assert.equal(calls.length, 0);
  assert.equal((await links(sourceId))[0].dispatchState, "CLAIMED");
});

test("dispatch admission re-checks generation and bot eligibility", { skip }, async () => {
  const sourceId = await setup(deliver());
  await run(sourceId, [[]]);
  await run(sourceId, [[item("g1"), item("g2")]]);
  await gt.configureSource(SUBJECT, LIST, { deliveryBotId: BOT() }); // any edit bumps the generation
  const calls: string[] = [];
  await gt.deliverPendingDispatches(sourceId, { dispatch: okDispatch(calls) as never, botEligible: async () => true });
  assert.equal(calls.length, 0);
  assert.deepEqual((await links(sourceId)).map((l) => l.dispatchState), ["SKIPPED", "SKIPPED"]);

  SUBJECT = `${SUBJECT}-b`;
  const other = await setup(deliver());
  await run(other, [[]]);
  await run(other, [[item("p")]]);
  await gt.deliverPendingDispatches(other, { dispatch: okDispatch(calls) as never, botEligible: async () => false });
  assert.equal(calls.length, 0);
  const [link] = await links(other);
  assert.equal(link.dispatchState, "SKIPPED");
  assert.equal((await prisma.agentTask.findUniqueOrThrow({ where: { id: link.taskId! } })).status, "QUEUED");
});

test("completion, reopen and deletion add one note per Google revision", { skip }, async () => {
  const sourceId = await setup();
  await run(sourceId, [[]]);
  await run(sourceId, [[item("d")]]);
  const done = item("d", { status: "completed", updated: "2026-11-18T11:00:00.000Z" });
  await run(sourceId, [[done]]);
  await run(sourceId, [[done]]); // replayed page: no second note
  await run(sourceId, [[item("d", { updated: "2026-11-18T12:00:00.000Z" })]]);
  await run(sourceId, [[item("d", { deleted: true, updated: "2026-11-18T13:00:00.000Z" })]]);
  const [link] = await links(sourceId);
  const kinds = (await prisma.agentActivity.findMany({ where: { taskId: link.taskId!, type: "task.google_tasks_event" }, orderBy: { createdAt: "asc" } }))
    .map((a) => (a.meta as { kind: string }).kind);
  assert.deepEqual(kinds, ["routed", "completed", "reopened", "deleted"]);
  assert.ok(link.googleDeleted);
  const task = await prisma.agentTask.findUniqueOrThrow({ where: { id: link.taskId! } });
  assert.equal(task.status, "QUEUED"); // lifecycle is never mutated
});

test("Google edits apply until a local edit; then local wins and the candidate is kept", { skip }, async () => {
  const sourceId = await setup(deliver());
  await run(sourceId, [[]]);
  await run(sourceId, [[item("e")]]);
  await prisma.googleTaskLink.updateMany({ where: { sourceId }, data: { dispatchState: "SENT" } }); // isolate from dispatch
  await run(sourceId, [[item("e", { title: "Remote 1", updated: "2026-11-18T11:00:00.000Z" })]]);
  let [link] = await links(sourceId);
  assert.equal((await prisma.agentTask.findUniqueOrThrow({ where: { id: link.taskId! } })).title, "Remote 1");
  await prisma.agentTask.update({ where: { id: link.taskId! }, data: { title: "Local" } });
  const conflict = await run(sourceId, [[item("e", { title: "Remote 2", updated: "2026-11-18T12:00:00.000Z" })]]);
  assert.ok(conflict.results[0].ok && conflict.results[0].conflicts === 1);
  [link] = await links(sourceId);
  assert.equal((await prisma.agentTask.findUniqueOrThrow({ where: { id: link.taskId! } })).title, "Local");
  assert.equal(link.lastAppliedTitle, "Remote 1");
  assert.equal(link.candidateTitle, "Remote 2");
  assert.equal(link.dispatchState, "SENT"); // edits never dispatch
  assert.equal(await prisma.agentActivity.count({ where: { taskId: link.taskId!, type: "task.google_tasks_event", meta: { path: ["kind"], equals: "conflict" } } }), 1);
});

test("a same-page pair admits one task per bot; the other stays PENDING until the bot is free", { skip }, async () => {
  const sourceId = await setup(deliver());
  await run(sourceId, [[]]);
  await run(sourceId, [[item("a"), item("b")]]);
  const calls: string[] = [];
  const deps = { dispatch: okDispatch(calls) as never, botEligible: async () => true };
  await gt.deliverPendingDispatches(sourceId, deps);
  assert.equal(calls.length, 1);
  assert.deepEqual((await links(sourceId)).map((l) => l.dispatchState).sort(), ["PENDING", "SENT"]);
  assert.equal(await prisma.agentTask.count({ where: { agentBotId: BOT(), status: "IN_PROGRESS" } }), 1);
  // Still busy: a later sweep leaves it PENDING, never SKIPPED.
  await gt.deliverPendingDispatches(sourceId, deps);
  assert.equal(calls.length, 1);
  const sent = (await links(sourceId)).find((l) => l.dispatchState === "SENT")!;
  await prisma.agentTask.update({ where: { id: sent.taskId! }, data: { status: "COMPLETED" } });
  await gt.deliverPendingDispatches(sourceId, deps);
  assert.equal(calls.length, 2);
  assert.deepEqual((await links(sourceId)).map((l) => l.dispatchState), ["SENT", "SENT"]);
});

test("an already-working bot gets no new task", { skip }, async () => {
  const sourceId = await setup(deliver());
  await run(sourceId, [[]]);
  await run(sourceId, [[item("first")]]);
  const calls: string[] = [];
  const deps = { dispatch: okDispatch(calls) as never, botEligible: async () => true };
  await gt.deliverPendingDispatches(sourceId, deps);
  await run(sourceId, [[item("second")]]);
  await gt.deliverPendingDispatches(sourceId, deps);
  assert.equal(calls.length, 1);
  const second = (await links(sourceId)).find((l) => l.googleTaskId === "second")!;
  assert.equal(second.dispatchState, "PENDING");
  assert.equal((await prisma.agentTask.findUniqueOrThrow({ where: { id: second.taskId! } })).status, "QUEUED");
});

test("concurrent sweeps of two sources for one bot admit exactly one task", { skip }, async () => {
  const a = await setup(deliver());
  const b = (await gt.configureSource(SUBJECT, `${LIST}-b`, { title: "Other", enabled: true, ...deliver() })).id;
  for (const id of [a, b]) { await run(id, [[]]); await run(id, [[item(`x-${id}`)]]); }
  const calls: string[] = [];
  const deps = { dispatch: okDispatch(calls) as never, botEligible: async () => true };
  await Promise.all([gt.deliverPendingDispatches(a, deps), gt.deliverPendingDispatches(b, deps)]);
  assert.equal(calls.length, 1);
  assert.equal(await prisma.agentTask.count({ where: { agentBotId: BOT(), status: "IN_PROGRESS" } }), 1);
  const states = [...await links(a), ...await links(b)].map((l) => l.dispatchState).sort();
  assert.deepEqual(states, ["PENDING", "SENT"]);
});

test("Import existing creates open baselined tasks once, import only, from the latest Google content", { skip }, async () => {
  const sourceId = await setup(deliver());
  await run(sourceId, [[item("a"), item("b", { status: "completed" }), item("c", { deleted: true })]]);
  await run(sourceId, [[item("a", { title: "renamed", updated: "2026-11-18T11:00:00.000Z" })]]);
  assert.equal(await gt.countImportableExisting(sourceId), 1);
  const first = await gt.importExisting(sourceId);
  assert.deepEqual(first, { ok: true, created: 1 });
  assert.deepEqual(await gt.importExisting(sourceId), { ok: true, created: 0 });
  const [a] = await links(sourceId);
  assert.equal(a.origin, "BASELINE");
  assert.equal(a.dispatchState, null);
  const task = await prisma.agentTask.findUniqueOrThrow({ where: { id: a.taskId! } });
  assert.equal(task.title, "renamed");
  assert.equal(task.status, "QUEUED");
  assert.equal(task.agentBotId, null);
  assert.deepEqual(await gt.deliverPendingDispatches(sourceId), []);
});

test("Import existing refuses after disconnect", { skip }, async () => {
  const sourceId = await setup();
  await run(sourceId, [[item("a")]]);
  await gt.recordConnection(null);
  assert.deepEqual(await gt.importExisting(sourceId), { ok: false, reason: "not_connected" });
});

test("a run result is recorded: ok on the last page, a bounded code on failure, only for the owning run", { skip }, async () => {
  const sourceId = await setup();
  await run(sourceId, [[item("a")]]);
  let source = await prisma.googleTasksSource.findUniqueOrThrow({ where: { id: sourceId } });
  assert.equal(source.lastRunResult, "ok");
  const start = await gt.startRun(sourceId);
  assert.ok(start.ok);
  assert.equal(await gt.recordRunFailure(sourceId, "other-run", "tasks_rate_limited"), false);
  assert.equal(await gt.recordRunFailure(sourceId, start.fence.runId, "tasks_rate_limited"), true);
  source = await prisma.googleTasksSource.findUniqueOrThrow({ where: { id: sourceId } });
  assert.equal(source.lastRunResult, "tasks_rate_limited");
  assert.ok((await gt.startRun(sourceId)).ok, "a failed run releases its lease");
});

// ── Utility-model routing ─────────────────────────────────────────────

const eligible = (ids: string[]) => ({ botEligible: async (id: string) => ids.includes(id) });

test("a new import holds delivery until routed, then goes to the routed bot with its title untouched", { skip }, async () => {
  const sourceId = await setup(deliver());
  await run(sourceId, [[]]);
  const { results } = await run(sourceId, [[item("v", { title: "Rex fix the timeline" })]], new Date(), { route: false });
  const page = results[0];
  assert.ok(page.ok);
  assert.deepEqual(page.toRoute.map((r) => r.title), ["Rex fix the timeline"]);
  let [link] = await links(sourceId);
  assert.equal(link.dispatchState, "ROUTING");
  assert.deepEqual(await gt.deliverPendingDispatches(sourceId, { dispatch: okDispatch([]) as never, botEligible: async () => true }), []);

  const routed = `routed-${n}`;
  const result = await gt.applyRoute(link.id, { botId: routed, reason: "Rex is Vex misheard" }, eligible([routed]));
  assert.ok(result.applied && result.botId === routed);
  // Only the first answer counts.
  assert.equal((await gt.applyRoute(link.id, { botId: BOT(), reason: "late" }, eligible([BOT()]))).applied, false);
  [link] = await links(sourceId);
  assert.equal(link.routeState, "ROUTED");
  assert.equal(link.rawTitle, "Rex fix the timeline");
  assert.equal(link.routeReason, "Rex is Vex misheard");
  const task = await prisma.agentTask.findUniqueOrThrow({ where: { id: link.taskId! } });
  assert.equal(task.title, "Rex fix the timeline");
  const event = await prisma.agentActivity.findFirst({ where: { taskId: link.taskId!, type: "task.google_tasks_event" } });
  assert.match(JSON.stringify(event?.meta), /Rex fix the timeline.*Rex is Vex misheard/);

  const calls: string[] = [];
  await gt.deliverPendingDispatches(sourceId, { dispatch: okDispatch(calls) as never, botEligible: async () => true });
  assert.equal(calls.length, 1);
  assert.equal((await prisma.agentTask.findUniqueOrThrow({ where: { id: link.taskId! } })).agentBotId, routed);
});

test("an ineligible or missing bot keeps the list default and the original title", { skip }, async () => {
  const sourceId = await setup(deliver());
  await run(sourceId, [[]]);
  await run(sourceId, [[item("a", { title: "Noah call the vet" })]], new Date(), { route: false });
  const [link] = await links(sourceId);
  const result = await gt.applyRoute(link.id, { botId: "not-a-worker", reason: "guess" }, eligible([]));
  assert.ok(result.applied && result.botId === null);
  const fresh = await prisma.googleTaskLink.findUniqueOrThrow({ where: { id: link.id } });
  assert.equal(fresh.routeState, "DEFAULT");
  assert.equal(fresh.dispatchState, "PENDING");
  assert.equal(fresh.dispatchBotId, BOT());
  assert.equal((await prisma.agentTask.findUniqueOrThrow({ where: { id: link.taskId! } })).title, "Noah call the vet");
});

test("a route that never arrives times out to the default; no default bot means no delivery", { skip }, async () => {
  const sourceId = await setup({ userId: "test-user", mode: "DELIVER" });
  await run(sourceId, [[]]);
  await run(sourceId, [[item("t")]], new Date(), { route: false });
  await prisma.googleTaskLink.updateMany({ where: { sourceId }, data: { routeRequestedAt: new Date(Date.now() - gt.ROUTE_TIMEOUT_MS - 1000) } });
  await gt.deliverPendingDispatches(sourceId, { dispatch: okDispatch([]) as never, botEligible: async () => true });
  const [link] = await links(sourceId);
  assert.equal(link.routeState, "DEFAULT");
  assert.equal(link.dispatchState, "SKIPPED");
  assert.match(link.routeReason ?? "", /timed out/);
});

test("an answer after the deadline counts as the default, even before the sweep runs", { skip }, async () => {
  const sourceId = await setup(deliver());
  await run(sourceId, [[]]);
  await run(sourceId, [[item("l", { title: "Rex fix it" })]], new Date(), { route: false });
  const [link] = await links(sourceId);
  const project = await prisma.agentProject.create({ data: { name: `Late ${n}` } });
  const late = Date.now() + gt.ROUTE_TIMEOUT_MS + 1000;
  const routed = `routed-${n}`;
  const result = await gt.applyRoute(link.id, { botId: routed, project: project.name, reason: "named" },
    { ...eligible([routed]), now: late });
  assert.ok(result.applied && result.botId === null && result.project === null);
  const fresh = await prisma.googleTaskLink.findUniqueOrThrow({ where: { id: link.id } });
  assert.equal(fresh.routeState, "DEFAULT");
  assert.equal(fresh.dispatchBotId, BOT());
  assert.match(fresh.routeReason ?? "", /after the deadline/);
  const task = await prisma.agentTask.findUniqueOrThrow({ where: { id: link.taskId! } });
  assert.equal(task.title, "Rex fix it");
  assert.notEqual(task.projectId, project.id);
});

test("the project planner neither sees nor claims an import still waiting on its route", { skip }, async () => {
  const { unplannedWhere } = await import("./taskStore");
  const project = await prisma.agentProject.create({ data: { name: `Planner ${n}` } });
  const sourceId = await setup({ projectId: project.id });
  await run(sourceId, [[]]);
  await run(sourceId, [[item("h", { title: "Rex plan this" })]], new Date(), { route: false });
  const [link] = await links(sourceId);
  const task = await prisma.agentTask.findUniqueOrThrow({ where: { id: link.taskId! } });
  assert.equal(task.projectId, project.id);
  assert.equal(task.planned, false);
  // The cron's selection and its claim guard share this filter.
  assert.equal(await prisma.agentTask.count({ where: { ...unplannedWhere(project.id), id: task.id } }), 0);
  await gt.applyRoute(link.id, { reason: "no clear target" });
  assert.equal(await prisma.agentTask.count({ where: { ...unplannedWhere(project.id), id: task.id } }), 1);
  // Links from before routing (no route state) and tasks without a link stay plannable.
  await prisma.googleTaskLink.update({ where: { id: link.id }, data: { routeState: null } });
  const plain = await prisma.agentTask.create({ data: { shortId: `PLAIN-${n}`, title: "Plain", status: "QUEUED", planned: false, projectId: project.id } });
  assert.equal(await prisma.agentTask.count({ where: { ...unplannedWhere(project.id), id: { in: [task.id, plain.id] } } }), 2);
});

test("routing to a project keeps a local title edit", { skip }, async () => {
  const sourceId = await setup();
  await run(sourceId, [[]]);
  await run(sourceId, [[item("e", { title: "Vecs build it" })]], new Date(), { route: false });
  const [link] = await links(sourceId);
  await prisma.agentTask.update({ where: { id: link.taskId! }, data: { title: "My own title" } });
  const project = await prisma.agentProject.create({ data: { name: `Routing ${n}` } });
  await gt.applyRoute(link.id, { project: project.name.toUpperCase(), reason: "project named" });
  const task = await prisma.agentTask.findUniqueOrThrow({ where: { id: link.taskId! } });
  assert.equal(task.title, "My own title");
  assert.equal(task.projectId, project.id);
});

// ── Subtasks ──────────────────────────────────────────────────────────

const steps = (taskId: string) => prisma.agentStep.findMany({ where: { taskId }, orderBy: { orderIndex: "asc" } });

test("subtasks become steps of the parent's card, never cards or routing requests", { skip }, async () => {
  const sourceId = await setup();
  await run(sourceId, [[]]);
  // Child listed before its parent on the same page still finds the parent's card.
  const { results } = await run(sourceId, [[item("c1", { title: "Buy paint", parent: "p" }), item("p", { title: "Paint the fence" }),
    item("c2", { title: "Sand it", parent: "p", status: "completed" })]], new Date(), { route: false });
  assert.ok(results[0].ok);
  assert.deepEqual(results[0].toRoute.map((r) => r.title), ["Paint the fence"]);
  const parent = (await links(sourceId)).find((l) => l.googleTaskId === "p")!;
  assert.equal(await prisma.agentTask.count({ where: { title: { in: ["Buy paint", "Sand it"] } } }), 0);
  assert.deepEqual((await steps(parent.taskId!)).map((s) => [s.title, s.status]).sort(), [["Buy paint", "PENDING"], ["Sand it", "COMPLETED"]]);
});

test("a subtask's step follows Google completion, reopen, rename and deletion; a local rename wins", { skip }, async () => {
  const sourceId = await setup();
  await run(sourceId, [[]]);
  await run(sourceId, [[item("p"), item("c", { title: "Old", parent: "p" })]]);
  const child = (await links(sourceId)).find((l) => l.googleTaskId === "c")!;
  const at = (h: number) => `2026-11-18T1${h}:00:00.000Z`;
  await run(sourceId, [[item("c", { title: "New", parent: "p", status: "completed", updated: at(1) })]]);
  let step = await prisma.agentStep.findUniqueOrThrow({ where: { id: child.stepId! } });
  assert.deepEqual([step.title, step.status], ["New", "COMPLETED"]);
  await prisma.agentStep.update({ where: { id: step.id }, data: { title: "Mine" } });
  await run(sourceId, [[item("c", { title: "Newer", parent: "p", updated: at(2) })]]);
  step = await prisma.agentStep.findUniqueOrThrow({ where: { id: child.stepId! } });
  assert.deepEqual([step.title, step.status], ["Mine", "PENDING"]);
  await run(sourceId, [[item("c", { parent: "p", deleted: true, updated: at(3) })]]);
  assert.equal((await prisma.agentStep.findUniqueOrThrow({ where: { id: child.stepId! } })).status, "SKIPPED");
});

test("a subtask of a task that was never imported creates nothing", { skip }, async () => {
  const sourceId = await setup();
  await run(sourceId, [[item("old")]]); // baseline
  await run(sourceId, [[item("kid", { parent: "old" })]]);
  const kid = (await links(sourceId)).find((l) => l.googleTaskId === "kid")!;
  assert.equal(kid.taskId, null);
  assert.equal(kid.stepId, null);
});

test("Import existing brings baselined subtasks in as steps of their parent", { skip }, async () => {
  const sourceId = await setup();
  await run(sourceId, [[item("p", { title: "Parent" }), item("k", { title: "Kid", parent: "p" })]]); // baseline
  assert.equal(await gt.countImportableExisting(sourceId), 1);
  const imported = await gt.importExisting(sourceId);
  assert.ok(imported.ok && imported.created === 1);
  const parent = (await links(sourceId)).find((l) => l.googleTaskId === "p")!;
  assert.deepEqual((await steps(parent.taskId!)).map((s) => s.title), ["Kid"]);
});

test("a subtask read a page before its parent becomes a step once the parent has a card", { skip }, async () => {
  const sourceId = await setup();
  await run(sourceId, [[]]);
  const { results } = await run(sourceId, [[item("c", { title: "Prime it", parent: "p" })], [item("p", { title: "Paint" })]]);
  assert.ok(results.every((r) => r.ok));
  const parent = (await links(sourceId)).find((l) => l.googleTaskId === "p")!;
  assert.deepEqual((await steps(parent.taskId!)).map((s) => s.title), ["Prime it"]);
  assert.equal(await prisma.agentTask.count({ where: { title: "Prime it" } }), 0);
  // A replay of the child's page changes nothing.
  await run(sourceId, [[item("c", { title: "Prime it", parent: "p" })]]);
  assert.equal((await steps(parent.taskId!)).length, 1);
});

test("a new subtask of a baselined parent joins its card when Import existing runs", { skip }, async () => {
  const sourceId = await setup();
  await run(sourceId, [[item("p", { title: "Parent" })]]); // baseline
  await run(sourceId, [[item("k", { title: "Kid", parent: "p", updated: "2026-11-18T11:00:00.000Z" })]]);
  await run(sourceId, [[item("k", { title: "Kid, edited", parent: "p", updated: "2026-11-18T12:00:00.000Z" })]]);
  const imported = await gt.importExisting(sourceId);
  assert.ok(imported.ok && imported.created === 1);
  const parent = (await links(sourceId)).find((l) => l.googleTaskId === "p")!;
  assert.deepEqual((await steps(parent.taskId!)).map((s) => s.title), ["Kid, edited"]);
});

test("a local step rename committing during a Google rename is kept", { skip }, async () => {
  const sourceId = await setup();
  await run(sourceId, [[]]);
  await run(sourceId, [[item("p"), item("c", { title: "Old", parent: "p" })]]);
  const child = (await links(sourceId)).find((l) => l.googleTaskId === "c")!;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let locked!: () => void;
  const isLocked = new Promise<void>((resolve) => { locked = resolve; });
  // An operator's save holds the step row while the sync runs.
  const local = prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "AgentStep" WHERE "id" = ${child.stepId!} FOR UPDATE`;
    await tx.agentStep.update({ where: { id: child.stepId! }, data: { title: "Local" } });
    locked();
    await held;
  }, { timeout: 20_000 });
  await isLocked;
  const sync = run(sourceId, [[item("c", { title: "Cloud", parent: "p", updated: "2026-11-18T11:00:00.000Z" })]]);
  await new Promise((r) => setTimeout(r, 300));
  release();
  await local;
  await sync;
  assert.equal((await prisma.agentStep.findUniqueOrThrow({ where: { id: child.stepId! } })).title, "Local");
});

test("a Google edit that isn't a completion, reopen or deletion leaves local step status alone", { skip }, async () => {
  const sourceId = await setup();
  await run(sourceId, [[]]);
  await run(sourceId, [[item("p"), item("c", { title: "Do it", parent: "p" })]]);
  const child = (await links(sourceId)).find((l) => l.googleTaskId === "c")!;
  await prisma.agentStep.update({ where: { id: child.stepId! }, data: { status: "COMPLETED" } });
  await run(sourceId, [[item("c", { title: "Do it", notes: "more detail", parent: "p", updated: "2026-11-18T11:00:00.000Z" })]]);
  assert.equal((await prisma.agentStep.findUniqueOrThrow({ where: { id: child.stepId! } })).status, "COMPLETED");
  // An actual Google completion then reopen still moves it.
  await run(sourceId, [[item("c", { title: "Do it", parent: "p", status: "completed", updated: "2026-11-18T12:00:00.000Z" })]]);
  await run(sourceId, [[item("c", { title: "Do it", parent: "p", updated: "2026-11-18T13:00:00.000Z" })]]);
  assert.equal((await prisma.agentStep.findUniqueOrThrow({ where: { id: child.stepId! } })).status, "PENDING");
});

test("Import existing attaches a newly baselined subtask to a parent imported in an earlier run", { skip }, async () => {
  const sourceId = await setup();
  await run(sourceId, [[]]);
  await run(sourceId, [[item("p", { title: "Parent" })]]); // imported as a card
  await gt.configureSource(SUBJECT, LIST, { enabled: false });
  await gt.configureSource(SUBJECT, LIST, { enabled: true });
  await run(sourceId, [[item("c", { title: "Child", parent: "p" }), item("q", { title: "Other" })]]); // re-baseline
  const imported = await gt.importExisting(sourceId);
  assert.ok(imported.ok && imported.created === 1);
  const parent = (await links(sourceId)).find((l) => l.googleTaskId === "p")!;
  assert.deepEqual((await steps(parent.taskId!)).map((s) => s.title), ["Child"]);
});

test("Import existing attaches waiting subtasks even when many card-less parents also have them", { skip }, async () => {
  const sourceId = await setup();
  const done = Array.from({ length: 3 }, (_, i) => [item(`d${i}`, { status: "completed" }), item(`dk${i}`, { parent: `d${i}` })]).flat();
  await run(sourceId, [[...done, item("p", { title: "Open" }), item("k", { title: "Kid", parent: "p" })]]); // baseline
  const imported = await gt.importExisting(sourceId, 1); // a batch smaller than the card-less parents
  assert.ok(imported.ok && imported.created === 1);
  const parent = (await links(sourceId)).find((l) => l.googleTaskId === "p")!;
  assert.deepEqual((await steps(parent.taskId!)).map((s) => s.title), ["Kid"]);
});
