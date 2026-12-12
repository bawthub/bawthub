// TASK-1615 slice 2 lineage and resolution rules against real PostgreSQL:
// the r1 row lock, the one-r2 unique slot, and the resolution writes.
// Applies the real migrations to a fresh database (pgTestDatabase.ts: set
// TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let store: typeof import("./taskReviewStore");
let recheck: typeof import("./taskReviewRecheck");
let seq = 0;
let reviewSeq = 0;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1615");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("./prisma"));
  store = await import("./taskReviewStore");
  recheck = await import("./taskReviewRecheck");
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

const reviewer = { actorType: "bot" as const, actorId: "codex" };
const author = { actorType: "bot" as const, actorId: "byte" };
const signed = { provenance: "signed_turn", reviewerModel: "gpt-6-sol", reviewerProvider: "openai" };
const BLOCKER = { failureScenario: "two writers -> lost update" };

async function newTask() {
  seq += 1;
  const { rows } = await db!.raw.query<{ id: string; shortId: string }>(
    `INSERT INTO "AgentTask" ("id","shortId","title","status","updatedAt")
     VALUES ($1,$2,$3,'IN_PROGRESS'::"TaskStatus",now()) RETURNING "id","shortId"`,
    [`t1615-${seq}`, `TASK-${8000 + seq}`, `Fixture ${seq}`],
  );
  return { id: rows[0].id, shortId: rows[0].shortId, projectId: null };
}

/** An r1 with two Blockers and a Nit, by default recorded through the internal route. */
async function r1(task: { id: string; projectId: null }, options: { signedVia?: "INTERNAL_SIGNED" | null; verdict?: "REQUEST_CHANGES" | "APPROVE"; stage?: "DESIGN" | "IMPLEMENTATION" } = {}) {
  const verdict = options.verdict ?? "REQUEST_CHANGES";
  const findings = verdict === "REQUEST_CHANGES" ? [
    { severity: "BLOCKER" as const, title: "B1", detail: "first", ...BLOCKER },
    { severity: "BLOCKER" as const, title: "B2", detail: "second", ...BLOCKER },
    { severity: "NIT" as const, title: "N1", detail: "name" },
  ] : [{ severity: "NIT" as const, title: "N1", detail: "name" }];
  const { review } = await store.appendTaskReview(task, reviewer, {
    stage: options.stage ?? "IMPLEMENTATION", verdict, body: "r1", idempotencyKey: `codex:r1:${++reviewSeq}`,
    provenance: signed, findings,
  }, options.signedVia === null ? {} : { signedVia: options.signedVia ?? "INTERNAL_SIGNED" });
  return review;
}

function r2Input(resolutions: import("./taskReviewRecheck").ResolutionInput[], overrides: Partial<import("./taskReviewRecheck").RecheckInput> = {}) {
  return {
    stage: "IMPLEMENTATION" as const, verdict: "APPROVE" as const, body: "r2", idempotencyKey: `codex:r2:${seq}`,
    provenance: signed, resolutions, ...overrides,
  };
}

async function rejects(promise: Promise<unknown>, status: number, code: string) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof recheck.ReviewRuleError, String(error));
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    return true;
  });
}

test("happy path: r1 with two Blockers, r2 APPROVE fixes both; replay is identical or 409; no r3", { skip }, async () => {
  const task = await newTask();
  const first = await r1(task);
  assert.equal(first.round, 1);
  assert.equal(first.signedVia, "INTERNAL_SIGNED");
  const [b1, b2, nit] = first.findings;
  const resolutions = [
    { findingId: b1.id, resolution: "FIXED" as const, revision: "ABC1234" },
    { findingId: b2.id, resolution: "WITHDRAWN" as const, note: "misread the lock" },
    { findingId: nit.id, resolution: "DEFERRED" as const, task: task.shortId },
  ];
  const result = await recheck.appendRecheck(task, reviewer, first.id, r2Input(resolutions));
  assert.equal(result.replayed, false);
  assert.equal(result.review.round, 2);
  assert.equal(result.review.rechecksReviewId, first.id);
  assert.equal(result.review.signedVia, "INTERNAL_SIGNED");
  const stored = await prisma.agentTaskReviewFinding.findMany({ where: { reviewId: first.id }, orderBy: { ordinal: "asc" } });
  assert.deepEqual(stored.map((f) => [f.resolution, f.resolutionRevision, f.resolutionTaskId, f.resolvedByReviewId, f.resolvedByActorId]), [
    ["FIXED", "abc1234", null, result.review.id, "codex"],
    ["WITHDRAWN", null, null, result.review.id, "codex"],
    ["DEFERRED", null, task.id, result.review.id, "codex"],
  ]);
  // The history read carries the deferred task's shortId for the popup's TaskTag.
  const listed = await store.listTaskReviews(task.id, 10);
  const listedR1 = listed.reviews.find((review) => review.id === first.id)!;
  assert.deepEqual(listedR1.findings.map((f) => f.resolutionTask?.shortId ?? null), [null, null, task.shortId]);

  const replay = await recheck.appendRecheck(task, reviewer, first.id, r2Input(resolutions.map((r) => ({ ...r }))));
  assert.equal(replay.replayed, true);
  assert.equal(replay.review.id, result.review.id);
  assert.equal(replay.resolved.length, 3);
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input([resolutions[0], { ...resolutions[1], note: "other" }, resolutions[2]])), 409, "idempotency_conflict");
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input(resolutions.slice(0, 2))), 409, "idempotency_conflict");
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input(resolutions, { idempotencyKey: "codex:r2:other" })), 409, "recheck_exists");
  // An approving r2 has nothing to recheck (TASK-3035: only REQUEST_CHANGES of any round).
  await rejects(recheck.appendRecheck(task, reviewer, result.review.id, r2Input([], { idempotencyKey: "codex:r3" })), 409, "not_rechecked_round");
  const activity = await prisma.agentActivity.findMany({ where: { taskId: task.id, type: "task.review_added" } });
  assert.equal(activity.length, 2, "r1 and r2, no replay rows");
});

test("REQUEST_CHANGES may leave a Blocker open; APPROVE and an uncovered COMMENT may not", { skip }, async () => {
  const task = await newTask();
  const first = await r1(task);
  const [b1, b2] = first.findings;
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input([{ findingId: b1.id, resolution: "FIXED", revision: "abc1234" }])), 400, "blockers_unresolved");
  await assert.rejects(
    recheck.appendRecheck(task, reviewer, first.id, r2Input([{ findingId: b1.id, resolution: "FIXED", revision: "abc1234" }], { verdict: "APPROVE_WITH_CHANGES" })),
    (error: { details?: { findingIds: string[] } }) => { assert.deepEqual(error.details?.findingIds, [b2.id]); return true; },
  );
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input([
    { findingId: b1.id, resolution: "FIXED", revision: "abc1234" }, { findingId: b1.id, resolution: "WITHDRAWN" },
  ])), 400, "duplicate_resolution");
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input([], { verdict: "COMMENT" })), 400, "blockers_unresolved");
  assert.equal(await prisma.agentTaskReview.count({ where: { rechecksReviewId: first.id } }), 0, "refused rechecks leave no row");

  const stop = await recheck.appendRecheck(task, reviewer, first.id, r2Input(
    [{ findingId: b1.id, resolution: "FIXED", revision: "abc1234" }], { verdict: "REQUEST_CHANGES" },
  ));
  assert.equal(stop.review.verdict, "REQUEST_CHANGES");
  const stored = await prisma.agentTaskReviewFinding.findMany({ where: { reviewId: first.id }, orderBy: { ordinal: "asc" } });
  assert.deepEqual(stored.map((f) => f.resolution), ["FIXED", "OPEN", "OPEN"]);
});

test("COMMENT r2 may defer a scoped Blocker but never APPROVE it or create r3; replay ignores mutable evidence", { skip }, async (t) => {
  let reads = 0;
  t.mock.method(globalThis, "fetch", async () => {
    reads += 1;
    return Response.json({ data: [] });
  });
  const task = await newTask();
  const target = await newTask();
  const first = await r1(task);
  const [b1, b2] = first.findings;
  const step = await prisma.agentStep.create({ data: {
    taskId: task.id, orderIndex: 0, title: "Coordinator scope ruling", status: "COMPLETED",
    output: JSON.stringify({ disposition: "DEFERRED_TO_TASK", findingId: b2.id, task: target.id, note: "Separate follow-up scope" }),
  } });
  await prisma.agentActivity.create({ data: {
    type: "step.created", taskId: task.id, actorType: "user", actorId: "user-fixture",
    meta: { stepIds: [step.id], count: 1 },
  } });
  const input = r2Input([{ findingId: b1.id, resolution: "FIXED", revision: "abc1234" }], {
    verdict: "COMMENT", deferrals: [{ findingId: b2.id, task: target.shortId, scopeStep: step.id }],
  });
  await rejects(recheck.appendRecheck(task, reviewer, first.id, { ...input, verdict: "APPROVE" }), 400, "blockers_unresolved");
  await rejects(recheck.appendRecheck(task, reviewer, first.id, { ...input, verdict: "APPROVE_WITH_CHANGES" }), 400, "blockers_unresolved");
  await rejects(recheck.appendRecheck(task, reviewer, first.id, {
    ...input, resolutions: [...input.resolutions, { findingId: b2.id, resolution: "WITHDRAWN" }],
  }), 400, "duplicate_resolution");
  const result = await recheck.appendRecheck(task, reviewer, first.id, input);
  const finding = await prisma.agentTaskReviewFinding.findUniqueOrThrow({ where: { id: b2.id } });
  assert.equal(finding.resolution, "OPEN");
  assert.equal(finding.resolvedByReviewId, null);
  assert.equal((finding.deferral as Record<string, unknown>).deferredByReviewId, result.review.id);
  assert.equal(result.deferred?.length, 1);
  assert.equal(await prisma.agentTaskReviewFinding.count({ where: { reviewId: first.id, severity: "BLOCKER", resolution: "OPEN" } }), 1);
  await prisma.agentStep.delete({ where: { id: step.id } });
  const before = reads;
  assert.equal((await recheck.appendRecheck(task, reviewer, first.id, input)).replayed, true);
  assert.equal(reads, before, "replay never reloads capabilities or scope evidence");
  await rejects(recheck.appendRecheck(task, reviewer, first.id, {
    ...input, deferrals: [{ ...input.deferrals![0], scopeStep: "other-step" }],
  }), 409, "idempotency_conflict");
  await rejects(recheck.appendRecheck(task, reviewer, result.review.id, r2Input([], { idempotencyKey: "no-r3" })), 409, "not_rechecked_round");
});

test("lineage rules 1-7 each refuse, and refusals write nothing", { skip }, async () => {
  const task = await newTask();
  const other = await newTask();
  const first = await r1(task);
  const [b1, b2, nit] = first.findings;
  const both = [
    { findingId: b1.id, resolution: "FIXED" as const, revision: "abc1234" },
    { findingId: b2.id, resolution: "FIXED" as const, revision: "abc1234" },
  ];
  // 1: same task, round-1 REQUEST_CHANGES, same stage.
  await rejects(recheck.appendRecheck(other, reviewer, first.id, r2Input(both)), 404, "review_not_found");
  const approved = await r1(task, { verdict: "APPROVE" });
  await rejects(recheck.appendRecheck(task, reviewer, approved.id, r2Input([])), 409, "not_rechecked_round");
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input(both, { stage: "DESIGN" })), 400, "stage_mismatch");
  // 2: only the r1's reviewer, and only a marked r1.
  await rejects(recheck.appendRecheck(task, author, first.id, r2Input(both)), 403, "recheck_reviewer_only");
  // B2: a row as old public code wrote it (signed_turn text, no marker) cannot be rechecked.
  const legacy = await r1(task, { signedVia: null });
  assert.equal(legacy.signedVia, null);
  assert.equal(legacy.provenance, "signed_turn");
  await rejects(recheck.appendRecheck(task, reviewer, legacy.id, r2Input(legacy.findings.slice(0, 2).map((f) => ({
    findingId: f.id, resolution: "FIXED" as const, revision: "abc1234",
  })))), 409, "r1_not_signed");
  // 3: the r2 itself must come from a signed turn.
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input(both, { provenance: { provenance: "unsigned" } })), 403, "signed_turn_required");
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input(both, { provenance: undefined })), 403, "signed_turn_required");
  // 4: a Blocker is never DEFERRED; FIXED needs a hex revision.
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input([both[0], { findingId: b2.id, resolution: "DEFERRED", task: task.shortId }])), 400, "blocker_not_deferrable");
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input([both[0], { findingId: b2.id, resolution: "FIXED", revision: "main" }])), 400, "invalid_resolution");
  // 5: a DEFERRED non-Blocker needs an existing task.
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input([...both, { findingId: nit.id, resolution: "DEFERRED", task: "TASK-999999" }])), 400, "deferred_task_not_found");
  // 6: every finding belongs to the r1.
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input([...both, { findingId: legacy.findings[2].id, resolution: "WITHDRAWN" }])), 400, "finding_not_in_review");
  assert.equal(await prisma.agentTaskReview.count({ where: { taskId: task.id, round: 2 } }), 0, "no refused recheck left a row");
  const open = await prisma.agentTaskReviewFinding.count({ where: { reviewId: first.id, resolution: "OPEN" } });
  assert.equal(open, 3);
});

test("DESIGN r2 fixes a Blocker with a resolution note, preserving replay and IMPLEMENTATION strictness", { skip }, async () => {
  const task = await newTask();
  const first = await r1(task, { stage: "DESIGN" });
  const [b1, b2] = first.findings;
  const resolutions = [
    { findingId: b1.id, resolution: "FIXED" as const, note: "Revised the threat model in the task response and approved D3." },
    { findingId: b2.id, resolution: "WITHDRAWN" as const, note: "Original premise was wrong." },
  ];
  const input = r2Input(resolutions, { stage: "DESIGN" });
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input([
    { findingId: b1.id, resolution: "FIXED", note: "  " }, resolutions[1],
  ], { stage: "DESIGN" })), 400, "invalid_resolution");
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input([
    { findingId: b1.id, resolution: "FIXED", note: "x".repeat(2001) }, resolutions[1],
  ], { stage: "DESIGN" })), 400, "invalid_resolution");
  const result = await recheck.appendRecheck(task, reviewer, first.id, input);
  assert.equal(result.replayed, false);
  assert.deepEqual(result.resolved.map((finding) => [finding.resolution, finding.resolutionRevision, finding.resolutionNote]), [
    ["FIXED", null, resolutions[0].note], ["WITHDRAWN", null, resolutions[1].note],
  ]);
  const replay = await recheck.appendRecheck(task, reviewer, first.id, input);
  assert.equal(replay.replayed, true);
  assert.equal(replay.review.id, result.review.id);
  await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input([
    { ...resolutions[0], note: "Different design" }, resolutions[1],
  ], { stage: "DESIGN" })), 409, "idempotency_conflict");

  const implementation = await r1(task);
  await rejects(recheck.appendRecheck(task, reviewer, implementation.id, r2Input([
    { findingId: implementation.findings[0].id, resolution: "FIXED", note: "No commit yet" },
  ])), 400, "invalid_resolution");
  assert.equal(await prisma.agentTaskReview.count({ where: { rechecksReviewId: implementation.id } }), 0);
});

test("DESIGN non-Blocker can be FIXED with a note; IMPLEMENTATION still requires revision", { skip }, async () => {
  const task = await newTask();
  const design = await r1(task, { stage: "DESIGN", verdict: "APPROVE" });
  const fix = { resolution: "FIXED" as const, note: "Updated the task acceptance criteria.", provenance: signed };
  const done = await recheck.resolveFinding(task, author, design.id, design.findings[0].id, fix);
  assert.deepEqual([done.finding.resolution, done.finding.resolutionRevision, done.finding.resolutionNote],
    ["FIXED", null, fix.note]);
  assert.equal((await recheck.resolveFinding(task, author, design.id, design.findings[0].id, fix)).replayed, true);
  const implementation = await r1(task, { verdict: "APPROVE" });
  await rejects(recheck.resolveFinding(task, author, implementation.id, implementation.findings[0].id, fix), 400, "invalid_resolution");
});

test("catalog evidence resolves Blockers by signed reviewer r2, preserves slug case and replays canonically", { skip }, async () => {
  const task = await newTask();
  const first = await r1(task);
  const [b1, b2] = first.findings;
  const hash = "AB".repeat(32);
  const ref = `ops-catalog:Bawthub.Foo_bar-1@v3#sha256:${hash}`;
  const resolutions = [
    { findingId: b1.id, resolution: "FIXED" as const, revision: ref },
    { findingId: b2.id, resolution: "FIXED" as const, revision: "ABC1234" },
  ];
  const result = await recheck.appendRecheck(task, reviewer, first.id, r2Input(resolutions, { targetRevision: ref }));
  assert.equal(result.replayed, false);
  assert.equal(result.review.targetRevision, ref);
  const stored = await prisma.agentTaskReviewFinding.findMany({ where: { reviewId: first.id }, orderBy: { ordinal: "asc" } });
  assert.deepEqual(stored.slice(0, 2).map((f) => f.resolutionRevision), [
    `ops-catalog:Bawthub.Foo_bar-1@v3#sha256:${hash.toLowerCase()}`, "abc1234",
  ]);
  const replay = await recheck.appendRecheck(task, reviewer, first.id, r2Input(resolutions, { targetRevision: ref }));
  assert.equal(replay.replayed, true);
  assert.equal(replay.review.id, result.review.id);
  for (const invalid of ["ops-catalog:foo@v0#sha256:" + hash, "git:abc1234", "ops-other:foo@v3#sha256:" + hash]) {
    await rejects(recheck.appendRecheck(task, reviewer, first.id, r2Input([{ findingId: b1.id, resolution: "FIXED", revision: invalid }])), 400, "invalid_resolution");
  }
});

test("catalog evidence on a non-Blocker direct resolve is idempotent and keeps the signed boundary", { skip }, async () => {
  const task = await newTask();
  const first = await r1(task, { verdict: "APPROVE" });
  const ref = `ops-catalog:Ops.Reconcile@v2#sha256:${"AB".repeat(32)}`;
  const fix = { resolution: "FIXED" as const, revision: ref, provenance: signed };
  await rejects(recheck.resolveFinding(task, author, first.id, first.findings[0].id, { ...fix, provenance: { provenance: "unsigned" } }), 403, "signed_turn_required");
  const done = await recheck.resolveFinding(task, author, first.id, first.findings[0].id, fix);
  assert.equal(done.replayed, false);
  assert.equal(done.finding.resolutionRevision, `ops-catalog:Ops.Reconcile@v2#sha256:${"ab".repeat(32)}`);
  const replay = await recheck.resolveFinding(task, author, first.id, first.findings[0].id, { ...fix, revision: `ops-catalog:Ops.Reconcile@v2#sha256:${"ab".repeat(32)}` });
  assert.equal(replay.replayed, true);
});

test("concurrent rechecks of one r1: exactly one wins, the other gets 409 recheck_exists", { skip }, async () => {
  const task = await newTask();
  const first = await r1(task);
  const both = first.findings.slice(0, 2).map((f) => ({ findingId: f.id, resolution: "FIXED" as const, revision: "abc1234" }));
  const results = await Promise.allSettled([
    recheck.appendRecheck(task, reviewer, first.id, r2Input(both, { idempotencyKey: "race-a" })),
    recheck.appendRecheck(task, reviewer, first.id, r2Input(both, { idempotencyKey: "race-b", body: "other" })),
  ]);
  const won = results.filter((r) => r.status === "fulfilled");
  const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  assert.equal(won.length, 1);
  assert.equal(lost.length, 1);
  assert.ok(lost[0].reason instanceof recheck.ReviewRuleError);
  assert.equal(lost[0].reason.code, "recheck_exists");
  assert.equal(await prisma.agentTaskReview.count({ where: { rechecksReviewId: first.id } }), 1);
});

test("an r2 cannot carry a finding already resolved, so its replay always matches its first write", { skip }, async () => {
  // Codex r1 B1 (cmvrpxza200po0mnzzysifcxe): the Nit was resolved by the author
  // first; an r2 that repeated it succeeded as a no-op, then its own retry 409'd.
  const task = await newTask();
  const first = await r1(task);
  const [b1, b2, nit] = first.findings;
  const nitFix = { resolution: "FIXED" as const, revision: "abc1234" };
  await recheck.resolveFinding(task, author, first.id, nit.id, { ...nitFix, provenance: signed });
  const blockers = [
    { findingId: b1.id, resolution: "FIXED" as const, revision: "abc1234" },
    { findingId: b2.id, resolution: "FIXED" as const, revision: "abc1234" },
  ];
  await assert.rejects(
    recheck.appendRecheck(task, reviewer, first.id, r2Input([...blockers, { findingId: nit.id, ...nitFix }])),
    (error: unknown) => {
      assert.ok(error instanceof recheck.ReviewRuleError);
      assert.deepEqual([error.status, error.code, error.details?.findingIds], [409, "finding_already_resolved", [nit.id]]);
      return true;
    },
  );
  assert.equal(await prisma.agentTaskReview.count({ where: { rechecksReviewId: first.id } }), 0, "the refusal writes nothing");
  assert.equal(await prisma.agentTaskReviewFinding.count({ where: { reviewId: first.id, resolution: "OPEN" } }), 2);

  const done = await recheck.appendRecheck(task, reviewer, first.id, r2Input(blockers));
  assert.equal(done.replayed, false);
  const replay = await recheck.appendRecheck(task, reviewer, first.id, r2Input(blockers.map((r) => ({ ...r }))));
  assert.equal(replay.replayed, true);
  assert.equal(replay.review.id, done.review.id);
  const stored = await prisma.agentTaskReviewFinding.findUniqueOrThrow({ where: { id: nit.id } });
  assert.deepEqual([stored.resolvedByReviewId, stored.resolvedByActorId], [null, "byte"], "the author's resolution is untouched");
});

test("resolve route: Blocker needs a recheck, only the reviewer withdraws, same value is a no-op", { skip }, async () => {
  const task = await newTask();
  const first = await r1(task, { verdict: "APPROVE" });
  const nit = first.findings[0];
  const blockerReview = await r1(task);
  const fix = { resolution: "FIXED" as const, revision: "abc1234", provenance: signed };
  await rejects(recheck.resolveFinding(task, author, blockerReview.id, blockerReview.findings[0].id, fix), 409, "blocker_requires_recheck");
  await rejects(recheck.resolveFinding(task, author, first.id, nit.id, { resolution: "WITHDRAWN", provenance: signed }), 403, "withdraw_reviewer_only");
  await rejects(recheck.resolveFinding(task, author, first.id, nit.id, { ...fix, provenance: { provenance: "unsigned" } }), 403, "signed_turn_required");
  await rejects(recheck.resolveFinding(task, author, blockerReview.id, nit.id, fix), 404, "finding_not_found");

  const done = await recheck.resolveFinding(task, author, first.id, nit.id, fix);
  assert.equal(done.replayed, false);
  assert.deepEqual([done.finding.resolution, done.finding.resolutionRevision, done.finding.resolvedByReviewId, done.finding.resolvedByActorId],
    ["FIXED", "abc1234", null, "byte"]);
  const again = await recheck.resolveFinding(task, author, first.id, nit.id, fix);
  assert.equal(again.replayed, true);
  await rejects(recheck.resolveFinding(task, reviewer, first.id, nit.id, { resolution: "WITHDRAWN", provenance: signed }), 409, "finding_already_resolved");
  const activity = await prisma.agentActivity.findMany({ where: { taskId: task.id, type: "task.review_finding_resolved" } });
  assert.equal(activity.length, 1, "the no-op writes no activity");
});

test("TASK-3035: a REQUEST_CHANGES r2 can itself be rechecked as r3", { skip }, async () => {
  const task = await newTask();
  const first = await r1(task);
  const [b1, b2] = first.findings;
  const r2 = await recheck.appendRecheck(task, reviewer, first.id, r2Input([
    { findingId: b1.id, resolution: "FIXED", revision: "abc1234" },
  ], {
    verdict: "REQUEST_CHANGES", idempotencyKey: "codex:r2:3035",
    findings: [{ severity: "BLOCKER" as const, title: "new", detail: "new blocker", ...BLOCKER }],
  }));
  assert.equal(r2.review.round, 2);
  const [nb] = r2.review.findings;
  const r3 = await recheck.appendRecheck(task, reviewer, r2.review.id, r2Input([
    { findingId: nb.id, resolution: "FIXED", revision: "def5678" },
    // r1's b2 is still open in the chain, so an approving r3 must close it too.
    { findingId: b2.id, resolution: "FIXED", revision: "def5678" },
  ], { idempotencyKey: "codex:r3:3035" }));
  assert.equal(r3.review.round, 3);
  assert.equal(r3.review.rechecksReviewId, r2.review.id);
});

test("TASK-3035: after a standalone APPROVE closed a Blocker, the recheck covers only the still-open ones", { skip }, async () => {
  const task = await newTask();
  const first = await r1(task);
  const [b1, b2] = first.findings;
  await store.appendTaskReview(task, reviewer, {
    stage: "IMPLEMENTATION", verdict: "APPROVE", body: "ok", targetRevision: "abc1234",
    idempotencyKey: "codex:approve:3035", provenance: signed,
  }, { signedVia: "INTERNAL_SIGNED" });
  const closed = await prisma.agentTaskReviewFinding.findMany({ where: { id: { in: [b1.id, b2.id] } } });
  assert.deepEqual(closed.map((f) => [f.resolution, f.resolutionRevision]), [["FIXED", "abc1234"], ["FIXED", "abc1234"]]);
  const r2 = await recheck.appendRecheck(task, reviewer, first.id, r2Input([], { idempotencyKey: "codex:r2:after-approve" }));
  assert.equal(r2.review.verdict, "APPROVE");
});

/** r1 REQUEST_CHANGES with Blockers; r2 REQUEST_CHANGES recheck that adds and resolves nothing. */
async function chainToR2(task: { id: string; projectId: null }, key: string) {
  const first = await r1(task);
  const r2 = await recheck.appendRecheck(task, reviewer, first.id, r2Input([], {
    verdict: "REQUEST_CHANGES", idempotencyKey: `codex:r2:${key}`,
  }));
  return { first, r2: r2.review };
}

test("TASK-3035: an r3 resolves the r1 Blockers left open by an empty r2", { skip }, async () => {
  const task = await newTask();
  const { first, r2 } = await chainToR2(task, "chain-ok");
  const [b1, b2] = first.findings;
  const r3 = await recheck.appendRecheck(task, reviewer, r2.id, r2Input([
    { findingId: b1.id, resolution: "FIXED", revision: "abc1234" },
    { findingId: b2.id, resolution: "WITHDRAWN" },
  ], { idempotencyKey: "codex:r3:chain-ok" }));
  assert.equal(r3.review.round, 3);
  const rows = await prisma.agentTaskReviewFinding.findMany({ where: { id: { in: [b1.id, b2.id] } }, orderBy: { ordinal: "asc" } });
  assert.deepEqual(rows.map((f) => [f.resolution, f.resolvedByReviewId]), [["FIXED", r3.review.id], ["WITHDRAWN", r3.review.id]]);
  const replay = await recheck.appendRecheck(task, reviewer, r2.id, r2Input([
    { findingId: b1.id, resolution: "FIXED", revision: "abc1234" },
    { findingId: b2.id, resolution: "WITHDRAWN" },
  ], { idempotencyKey: "codex:r3:chain-ok" }));
  assert.equal(replay.replayed, true);
});

test("TASK-3035: an approving r3 cannot leave an r1 Blocker open", { skip }, async () => {
  const task = await newTask();
  const { first, r2 } = await chainToR2(task, "chain-missing");
  const [b1, b2] = first.findings;
  await rejects(recheck.appendRecheck(task, reviewer, r2.id, r2Input([], { idempotencyKey: "codex:r3:none" })), 400, "blockers_unresolved");
  await rejects(recheck.appendRecheck(task, reviewer, r2.id, r2Input([
    { findingId: b1.id, resolution: "FIXED", revision: "abc1234" },
  ], { idempotencyKey: "codex:r3:partial" })), 400, "blockers_unresolved");
  const open = await prisma.agentTaskReviewFinding.findMany({ where: { id: { in: [b1.id, b2.id] }, resolution: "OPEN" } });
  assert.equal(open.length, 2);
});
