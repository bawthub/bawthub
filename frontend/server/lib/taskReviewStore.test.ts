import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import { Prisma, type AgentTaskReview } from "@prisma/client";

const reviews: AgentTaskReview[] = [];
const createdData: unknown[] = [];
const activities: Array<{ type: string; taskId: string | null; meta?: unknown }> = [];
let failActivity = false;
let sequence = 0;
const db = {
  agentTask: {
    findUnique: async ({ where }: { where: { id?: string; shortId?: string } }) =>
      where.id === "db-task-1" || where.shortId === "TASK-1147" ? { id: "db-task-1", projectId: "project-1" } : null,
  },
  agentTaskReview: {
    findUnique: async ({ where }: { where: { taskId_actorType_actorId_idempotencyKey: { taskId: string; actorType: string; actorId: string; idempotencyKey: string } } }) => {
      const key = where.taskId_actorType_actorId_idempotencyKey;
      return reviews.find((r) => r.taskId === key.taskId && r.actorType === key.actorType && r.actorId === key.actorId && r.idempotencyKey === key.idempotencyKey) ?? null;
    },
    create: async ({ data }: { data: Omit<AgentTaskReview, "id" | "createdAt" | "source" | "sourceNote"> & { findings?: { create: Array<Record<string, unknown>> } } }) => {
      const { findings, ...columns } = data;
      const id = `review-${++sequence}`;
      const review = {
        ...columns, id, createdAt: new Date(`2026-10-17T12:00:0${sequence}.000Z`), source: "DIRECT", sourceNote: null,
        findings: (findings?.create ?? []).map((finding, index) => ({ ...finding, id: `${id}-finding-${index + 1}`, reviewId: id })),
      } as unknown as AgentTaskReview;
      createdData.push(data);
      reviews.push(review);
      return review;
    },
    findMany: async ({ where, take }: { where: { taskId: string; OR?: Array<{ createdAt: { lt: Date } } | { createdAt: Date; id: { lt: string } }> }; take: number }) =>
      reviews.filter((r) => r.taskId === where.taskId && (!where.OR || where.OR.some((condition) =>
        condition.createdAt instanceof Date ? r.createdAt.getTime() === condition.createdAt.getTime() && r.id < (condition as { id: { lt: string } }).id.lt : r.createdAt < condition.createdAt.lt,
      ))).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id)).slice(0, take),
    count: async ({ where }: { where: { taskId: string } }) => reviews.filter((r) => r.taskId === where.taskId).length,
  },
  agentActivity: {
    create: async ({ data }: { data: { type: string; taskId: string | null; meta?: unknown } }) => {
      if (failActivity) throw new Error("activity failed");
      activities.push(data);
    },
  },
};
let store: typeof import("./taskReviewStore");
const tables = new Set(["AgentTaskReview", "AgentTaskReviewFinding"]);
/** `Table.column` entries information_schema leaves out, simulating a pending migration. */
const droppedColumns = new Set<string>();
let schemaQueryFails = false;
let schemaQueries = 0;
let clock = 0;
let advanceClock = true;
const client: Record<string, unknown> = {
  ...db,
  agentTaskReviewFinding: {},
  // Stands in for information_schema.columns: every column the generated client knows.
  $queryRaw: async () => {
    schemaQueries++;
    if (schemaQueryFails) throw new Error("connection lost");
    const enums = Prisma as unknown as Record<string, Record<string, string>>;
    return [...tables].flatMap((table) => Object.values(enums[`${table}ScalarFieldEnum`])
      .filter((column) => !droppedColumns.has(`${table}.${column}`))
      .map((column) => ({ table, column })));
  },
  $transaction: async <T>(fn: (tx: typeof db) => Promise<T>): Promise<T> => {
    const count = reviews.length;
    try { return await fn(db); } catch (err) { reviews.splice(count); throw err; }
  },
};
before(async () => {
  mock.method(Date, "now", () => (clock += advanceClock ? 6_000 : 0));
  mock.module("./prisma", { namedExports: { prisma: client } });
  store = await import("./taskReviewStore");
});

test("TASK-1615: the review schema is ready only once the findings table and client exist", async () => {
  assert.equal(await store.isTaskReviewSchemaReady(), true);
  tables.delete("AgentTaskReviewFinding");
  try {
    assert.equal(await store.isTaskReviewSchemaReady(), false, "base table migrated, findings migration not yet");
  } finally { tables.add("AgentTaskReviewFinding"); }
  const delegate = client.agentTaskReviewFinding;
  delete client.agentTaskReviewFinding;
  try {
    assert.equal(await store.isTaskReviewSchemaReady(), false, "Prisma client generated before the findings model");
  } finally { client.agentTaskReviewFinding = delegate; }
  assert.equal(await store.isTaskReviewSchemaReady(), true);
});

test("TASK-1615 slice 2: the review schema is ready only once the round and resolution columns exist", async () => {
  droppedColumns.add("AgentTaskReview.round");
  try {
    assert.equal(await store.isTaskReviewSchemaReady(), false, "findings migrated, rounds migration not yet");
  } finally { droppedColumns.clear(); }
  assert.equal(await store.isTaskReviewSchemaReady(), true);
});

test("TASK-1499: any client column the database lacks makes the schema unready and is named", async () => {
  assert.deepEqual(await store.getTaskReviewSchemaStatus(), { ready: true, missing: [] });
  // An older column, not one of the slice-2 ones: the table exists, reads would hit P2022.
  droppedColumns.add("AgentTaskReview.reviewerModel");
  droppedColumns.add("AgentTaskReviewFinding.failureScenario");
  try {
    assert.deepEqual(await store.getTaskReviewSchemaStatus(), {
      ready: false, missing: ["AgentTaskReview.reviewerModel", "AgentTaskReviewFinding.failureScenario"],
    });
    assert.equal(await store.isTaskReviewSchemaReady(), false);
  } finally { droppedColumns.clear(); }
  tables.delete("AgentTaskReviewFinding");
  try {
    assert.deepEqual(await store.getTaskReviewSchemaStatus(), { ready: false, missing: ["AgentTaskReviewFinding"] });
  } finally { tables.add("AgentTaskReviewFinding"); }
  const delegate = client.agentTaskReviewFinding;
  delete client.agentTaskReviewFinding;
  try {
    assert.deepEqual(await store.getTaskReviewSchemaStatus(), { ready: false, missing: ["client:AgentTaskReviewFinding"] });
  } finally { client.agentTaskReviewFinding = delegate; }
  schemaQueryFails = true;
  try {
    assert.deepEqual(await store.getTaskReviewSchemaStatus(), { ready: false, missing: [], error: "Review schema check failed" });
  } finally { schemaQueryFails = false; }
  assert.deepEqual(await store.getTaskReviewSchemaStatus(), { ready: true, missing: [] });
});

test("schema readiness coalesces reads, expires successes and retries missing migrations", async () => {
  advanceClock = false;
  clock += 6_000;
  const before = schemaQueries;
  try {
    const values = await Promise.all([store.getTaskReviewSchemaStatus(), store.getTaskReviewSchemaStatus()]);
    assert.ok(values.every(value => value.ready));
    assert.equal(schemaQueries, before + 1);
    await store.getTaskReviewSchemaStatus();
    assert.equal(schemaQueries, before + 1);
    clock += 6_000;
    tables.delete("AgentTaskReviewFinding");
    assert.equal((await store.getTaskReviewSchemaStatus()).ready, false);
    tables.add("AgentTaskReviewFinding");
    assert.equal((await store.getTaskReviewSchemaStatus()).ready, true, "unready results must not be cached");
    assert.equal(schemaQueries, before + 3);
  } finally {
    tables.add("AgentTaskReviewFinding");
    advanceClock = true;
  }
});

const actor = { actorType: "user" as const, actorId: "operator" };
const task = { id: "db-task-1", projectId: "project-1" };
const input = { stage: "DESIGN" as const, verdict: "REQUEST_CHANGES" as const, body: "Fix evidence", idempotencyKey: "dispatch-attempt-1" };

test("review and activity are atomic; failure leaves neither row", async () => {
  failActivity = true;
  try {
    await assert.rejects(store.appendTaskReview(task, actor, input), /activity failed/);
    assert.equal(reviews.length, 0);
    assert.equal(activities.length, 0);
  } finally { failActivity = false; }
});

test("append is task-owned, scoped-idempotent, append-only and writes metadata without body", async () => {
  const first = await store.appendTaskReview(task, actor, input);
  assert.equal(first.replayed, false);
  assert.equal(first.review.actorId, "operator");
  assert.equal(activities.length, 1);
  assert.deepEqual(activities[0].meta, { reviewId: first.review.id, stage: "DESIGN", verdict: "REQUEST_CHANGES", findings: 0 });
  const replay = await store.appendTaskReview(task, actor, input);
  assert.equal(replay.replayed, true);
  assert.equal(replay.review.id, first.review.id);
  assert.equal(activities.length, 1);
  await assert.rejects(store.appendTaskReview(task, actor, { ...input, body: "Changed payload" }), store.ReviewConflictError);
  assert.equal(reviews.length, 1);
  const second = await store.appendTaskReview(task, actor, { ...input, idempotencyKey: "dispatch-attempt-2" });
  assert.notEqual(second.review.id, first.review.id);
  assert.equal(activities.length, 2);
});

test("task lookup accepts short ID and paginates newest first with stable opaque cursors", async () => {
  assert.deepEqual(await store.getReviewTask("db-task-1"), task);
  assert.deepEqual(await store.getReviewTask("task-1147"), task);
  assert.equal(await store.getReviewTask("TASK-9999"), null);
  const first = await store.listTaskReviews(task.id, 1);
  assert.equal(first.reviews.length, 1);
  assert.equal(first.total, 2, "total counts the whole task, not the page (TASK-1616 F4)");
  assert.ok(first.nextCursor);
  const cursor = store.decodeReviewCursor(first.nextCursor!);
  assert.equal(cursor?.taskId, task.id);
  const next = await store.listTaskReviews(task.id, 1, cursor!);
  assert.notEqual(next.reviews[0].id, first.reviews[0].id);
  assert.equal(next.nextCursor, null);
  assert.equal(next.total, 2, "a later page reports the same total");
  assert.equal(store.decodeReviewCursor("not-json"), null);
});

test("TASK-1249: provenance is stored at create, replays only when identical, and is absent from plain writes", async () => {
  const bot = { actorType: "bot" as const, actorId: "reviewer-bot" };
  const provenance = {
    reviewerModel: "model-r@path-r", reviewerProvider: "vendor-r", provenance: "signed_turn",
    provenanceNotes: ["requester_unresolved:no_delivery", "author_unresolved:no_commit_turn_record"],
  };
  const keyed = { ...input, idempotencyKey: "provenance-1", provenance };
  const first = await store.appendTaskReview(task, bot, keyed);
  assert.equal(first.replayed, false);
  assert.equal(first.review.reviewerModel, "model-r@path-r");
  assert.equal(first.review.crossProvider, null);
  assert.equal(first.review.authorModel, null);
  assert.deepEqual(first.review.provenanceNotes, provenance.provenanceNotes);

  const replay = await store.appendTaskReview(task, bot, { ...keyed, provenance: { ...provenance } });
  assert.equal(replay.replayed, true);
  assert.equal(replay.review.id, first.review.id);
  for (const changed of [
    { ...provenance, reviewerModel: "model-x@path-x" },
    { ...provenance, provenanceNotes: provenance.provenanceNotes.slice(1) },
    { ...provenance, provenance: "unsigned" },
    undefined,
  ]) {
    await assert.rejects(store.appendTaskReview(task, bot, { ...keyed, provenance: changed }), store.ReviewConflictError);
  }

  const plain = await store.appendTaskReview(task, bot, { ...input, idempotencyKey: "plain-1" });
  assert.equal("reviewerModel" in plain.review, false, "plain writes never name the new columns");
  const plainReplay = await store.appendTaskReview(task, bot, { ...input, idempotencyKey: "plain-1" });
  assert.equal(plainReplay.replayed, true);
});

test("TASK-1615: findings are written in order with the review, replay only when identical, and plain writes never name them", async () => {
  const findings = [
    { severity: "BLOCKER" as const, title: "Lock released early", detail: "Release after the write", file: "server/x.ts", line: 12, failureScenario: "two writers -> lost update" },
    { severity: "NIT" as const, title: "Name", detail: "Rename y" },
  ];
  const keyed = { ...input, idempotencyKey: "findings-1", findings };
  const first = await store.appendTaskReview(task, actor, keyed);
  assert.equal(first.replayed, false);
  const rows = (first.review as unknown as { findings: Array<Record<string, unknown>> }).findings;
  assert.deepEqual(rows.map((row) => [row.ordinal, row.severity, row.file, row.line, row.failureScenario]), [
    [1, "BLOCKER", "server/x.ts", 12, "two writers -> lost update"],
    [2, "NIT", null, null, null],
  ]);
  assert.deepEqual((activities.at(-1)?.meta as { findings: number }).findings, 2);

  const replay = await store.appendTaskReview(task, actor, { ...keyed, findings: findings.map((finding) => ({ ...finding })) });
  assert.equal(replay.replayed, true);
  assert.equal(replay.review.id, first.review.id);
  for (const changed of [
    findings.slice(1),
    [...findings].reverse(),
    [{ ...findings[0], line: 13 }, findings[1]],
    [findings[0], { ...findings[1], file: "server/y.ts" }],
    undefined,
  ]) {
    await assert.rejects(store.appendTaskReview(task, actor, { ...keyed, findings: changed }), store.ReviewConflictError);
  }

  createdData.length = 0;
  await store.appendTaskReview(task, actor, { ...input, idempotencyKey: "findings-plain" });
  assert.equal("findings" in (createdData[0] as object), false, "plain writes never name the findings relation");
});

test("TASK-1615 slice 2: verdict reviews are round 1, COMMENT has none, and only an internal write carries signedVia", async () => {
  createdData.length = 0;
  const bot = { actorType: "bot" as const, actorId: "codex" };
  const r1 = await store.appendTaskReview(task, bot, { ...input, idempotencyKey: "round-1" }, { signedVia: "INTERNAL_SIGNED" });
  const comment = await store.appendTaskReview(task, bot, { ...input, verdict: "COMMENT", idempotencyKey: "round-comment" });
  const data = createdData as Array<Record<string, unknown>>;
  assert.equal(data[0].round, 1);
  assert.equal(data[0].signedVia, "INTERNAL_SIGNED");
  assert.equal(data[1].round, null);
  assert.equal("signedVia" in data[1], false, "a public write never names signedVia");
  assert.equal("rechecksReviewId" in data[0], false, "a plain write never names the recheck link");

  // The same key replayed through the other path is a different write.
  await assert.rejects(store.appendTaskReview(task, bot, { ...input, idempotencyKey: "round-1" }), store.ReviewConflictError);
  await assert.rejects(
    store.appendTaskReview(task, bot, { ...input, verdict: "COMMENT", idempotencyKey: "round-comment" }, { signedVia: "INTERNAL_SIGNED" }),
    store.ReviewConflictError,
  );
  const replay = await store.appendTaskReview(task, bot, { ...input, idempotencyKey: "round-1" }, { signedVia: "INTERNAL_SIGNED" });
  assert.equal(replay.replayed, true);
  assert.equal(replay.review.id, r1.review.id);
  assert.equal(comment.replayed, false);
});

test("TASK-1615 slice 2: the rounds migration is additive only", async () => {
  const { readFile } = await import("node:fs/promises");
  const sql = (await readFile(new URL("../../prisma/migrations/20261028_task_review_rounds/migration.sql", import.meta.url), "utf8"))
    .split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
  // FK clauses say ON DELETE / ON UPDATE; a row-touching statement starts a line.
  for (const forbidden of [/^\s*(UPDATE|DELETE|INSERT|TRUNCATE)\b/im, /\bDROP\b/i, /\bALTER\s+COLUMN\b/i, /\bRENAME\b/i]) {
    assert.doesNotMatch(sql, forbidden);
  }
  // A NOT NULL column is allowed only with a constant default.
  for (const line of sql.split("\n").filter((l) => /NOT NULL/.test(l))) {
    assert.match(line, /NOT NULL DEFAULT '[A-Z]+'/, line);
  }
  assert.match(sql, /"signedVia" "AgentTaskReviewSignedVia"(,|;|\n)/, "signedVia has no default");
});

test("TASK-3035: a signed APPROVE closes the reviewer's own open Blockers at that stage", async () => {
  const calls: Array<{ op: string; args: Record<string, any> }> = [];
  const findingDb = {
    findMany: async (args: Record<string, any>) => { calls.push({ op: "findMany", args }); return [{ id: "f-blocker" }]; },
    updateMany: async (args: Record<string, any>) => { calls.push({ op: "updateMany", args }); return { count: 1 }; },
  };
  (db as Record<string, unknown>).agentTaskReviewFinding = findingDb;
  try {
    const bot = { actorType: "bot" as const, actorId: "nyx" };
    const approve = { stage: "IMPLEMENTATION" as const, verdict: "APPROVE" as const, body: "ok", targetRevision: "ABCDEF1", idempotencyKey: "approve-3035" };
    // Unsigned (public) APPROVE never closes anything.
    await store.appendTaskReview(task, bot, { ...approve, idempotencyKey: "approve-3035-public" });
    assert.equal(calls.length, 0);
    const { review } = await store.appendTaskReview(task, bot, approve, { signedVia: "INTERNAL_SIGNED" });
    const where = calls[0].args.where;
    assert.equal(where.severity, "BLOCKER");
    assert.equal(where.resolution, "OPEN");
    assert.deepEqual(where.review, { taskId: task.id, actorType: "bot", actorId: "nyx", stage: "IMPLEMENTATION", id: { not: review.id } });
    const data = calls[1].args.data;
    assert.equal(data.resolution, "FIXED");
    assert.equal(data.resolutionRevision, "abcdef1");
    assert.equal(data.resolvedByReviewId, review.id);
    assert.deepEqual((activities.at(-1)!.meta as Record<string, unknown>).resolved, [{ id: "f-blocker", resolution: "FIXED" }]);
    // IMPLEMENTATION without a valid revision closes nothing.
    calls.length = 0;
    await store.appendTaskReview(task, bot, { ...approve, targetRevision: "the latest", idempotencyKey: "approve-3035-norev" }, { signedVia: "INTERNAL_SIGNED" });
    assert.equal(calls.length, 0);
  } finally {
    delete (db as Record<string, unknown>).agentTaskReviewFinding;
  }
});
