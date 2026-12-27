// TASK-1615 slice 2: the r2 recheck and non-Blocker finding resolution.
// Reached only through the bearer-protected internal routes, after llm-bawt
// verified the reviewer's signed turn. Every rule here is enforced in one
// transaction holding a row lock on the r1, so concurrent rechecks serialize.
import { Prisma, type AgentTaskReviewFinding, type AgentTaskReviewFindingResolution } from "@prisma/client";
import { prisma } from "./prisma";
import { parseFixedRevision } from "@/lib/taskReviewRevision";
import { taskWhere } from "./taskLookup";
import { storedDeferral, type DeferralInput } from "@/lib/taskReviewDeferral";
import { loadScopeCoordinators, prepareDeferral, writeDeferral } from "./taskReviewDeferralEvidence";
import {
  FINDINGS_INCLUDE, provenanceColumns, sameReview, type ReviewInput, type ReviewWithFindings,
} from "./taskReviewStore";

export class ReviewRuleError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export type ResolutionValue = Exclude<AgentTaskReviewFindingResolution, "OPEN">;

/** One resolution as the caller sent it. `task` is a task ref for DEFERRED. */
export interface ResolutionInput {
  findingId: string;
  resolution: ResolutionValue;
  revision?: string;
  task?: string;
  note?: string;
}

const SIGNED_VIA = "INTERNAL_SIGNED" as const;

type Actor = { actorType: "bot"; actorId: string };
type Tx = Prisma.TransactionClient;
type TaskRef = { id: string; projectId: string | null };

/** The stored columns a resolution writes, compared on replay and no-op. */
interface ResolutionColumns {
  resolution: ResolutionValue;
  resolutionRevision: string | null;
  resolutionTaskId: string | null;
  resolutionNote: string | null;
}

function sameResolution(finding: AgentTaskReviewFinding, columns: ResolutionColumns): boolean {
  return finding.resolution === columns.resolution &&
    finding.resolutionRevision === columns.resolutionRevision &&
    finding.resolutionTaskId === columns.resolutionTaskId &&
    finding.resolutionNote === columns.resolutionNote;
}

/**
 * Shape checks that need no database. Severity-dependent rules (a Blocker is
 * never DEFERRED) are checked against the stored finding.
 */
export function checkResolutionShape(resolution: ResolutionInput, at: string, stage: "DESIGN" | "IMPLEMENTATION"): void {
  if (resolution.resolution === "FIXED") {
    // A design can be corrected before any artifact exists. Keep its explanation
    // in the audited resolution note, without weakening implementation evidence.
    if (stage === "DESIGN" && resolution.revision === undefined) {
      if (typeof resolution.note !== "string" || !resolution.note.trim() || resolution.note.length > 2000) {
        throw new ReviewRuleError(400, "invalid_resolution", `${at}: DESIGN FIXED without revision needs a 1-2000 character note`);
      }
    } else if (!parseFixedRevision(resolution.revision)) {
      throw new ReviewRuleError(400, "invalid_resolution", `${at}: FIXED needs a 7-64 hex commit or an ops-catalog revision reference`);
    }
    if (resolution.task !== undefined) throw new ReviewRuleError(400, "invalid_resolution", `${at}: FIXED takes no task`);
  } else if (resolution.resolution === "DEFERRED") {
    if (!resolution.task) throw new ReviewRuleError(400, "invalid_resolution", `${at}: DEFERRED needs task, the follow-up task`);
    if (resolution.revision !== undefined) throw new ReviewRuleError(400, "invalid_resolution", `${at}: DEFERRED takes no revision`);
  } else if (resolution.revision !== undefined || resolution.task !== undefined) {
    throw new ReviewRuleError(400, "invalid_resolution", `${at}: WITHDRAWN takes no revision or task`);
  }
}

async function resolutionColumns(tx: Tx, resolution: ResolutionInput, at: string): Promise<ResolutionColumns> {
  let resolutionTaskId: string | null = null;
  if (resolution.resolution === "DEFERRED") {
    const target = await tx.agentTask.findUnique({ where: taskWhere(resolution.task!), select: { id: true } });
    if (!target) throw new ReviewRuleError(400, "deferred_task_not_found", `${at}: task ${resolution.task} does not exist`);
    resolutionTaskId = target.id;
  }
  return {
    resolution: resolution.resolution,
    resolutionRevision: resolution.resolution === "FIXED" ? parseFixedRevision(resolution.revision)?.value ?? null : null,
    resolutionTaskId,
    resolutionNote: resolution.note ?? null,
  };
}

/**
 * Write one resolution on an OPEN finding. Another writer may have resolved
 * it first: the same values are kept, anything else is a conflict.
 */
async function writeResolution(
  tx: Tx, finding: AgentTaskReviewFinding, columns: ResolutionColumns,
  by: { reviewId: string | null; actor: Actor }, now: Date,
): Promise<{ finding: AgentTaskReviewFinding; changed: boolean }> {
  const { count } = await tx.agentTaskReviewFinding.updateMany({
    where: { id: finding.id, resolution: "OPEN" },
    data: {
      ...columns, resolvedByReviewId: by.reviewId,
      resolvedByActorType: by.actor.actorType, resolvedByActorId: by.actor.actorId, resolvedAt: now,
    },
  });
  const current = await tx.agentTaskReviewFinding.findUniqueOrThrow({ where: { id: finding.id } });
  if (count === 1) return { finding: current, changed: true };
  if (sameResolution(current, columns)) return { finding: current, changed: false };
  throw new ReviewRuleError(409, "finding_already_resolved", `Finding ${finding.id} is already ${current.resolution}`);
}

/** Lock the review row for this transaction; null when it is not on the task. */
async function lockReview(tx: Tx, taskId: string, reviewId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "AgentTaskReview" WHERE "id" = ${reviewId} AND "taskId" = ${taskId} FOR UPDATE
  `;
  return rows.length === 1;
}

function requireSignedTurn(input: { provenance?: { provenance?: string | null } }): void {
  if (input.provenance?.provenance !== "signed_turn") {
    throw new ReviewRuleError(403, "signed_turn_required", "Only a review from a verified signed turn can do this");
  }
}

export type RecheckInput = ReviewInput & { idempotencyKey: string; resolutions: ResolutionInput[]; deferrals?: DeferralInput[] };
export type RecheckResult = { review: ReviewWithFindings; resolved: AgentTaskReviewFinding[]; deferred?: AgentTaskReviewFinding[]; replayed: boolean };

/**
 * Record the r2 for `r1Id` and apply its resolutions, or replay the identical
 * earlier write. Rules are DESIGN r2 §3 (TASK-1615).
 */
export async function appendRecheck(task: TaskRef, actor: Actor, r1Id: string, input: RecheckInput): Promise<RecheckResult> {
  requireSignedTurn(input);
  const seen = new Set<string>();
  input.resolutions.forEach((resolution, index) => {
    if (seen.has(resolution.findingId)) {
      throw new ReviewRuleError(400, "duplicate_resolution", `resolutions[${index}] repeats finding ${resolution.findingId}`);
    }
    seen.add(resolution.findingId);
  });
  const deferrals = input.deferrals ?? [];
  for (const deferral of deferrals) {
    if (seen.has(deferral.findingId)) throw new ReviewRuleError(400, "duplicate_resolution", "A finding may occur only once across resolutions and deferrals");
    seen.add(deferral.findingId);
  }
  if (input.verdict === "COMMENT" && input.findings?.some((finding) => finding.severity === "BLOCKER")) {
    throw new ReviewRuleError(400, "comment_new_blocker", "A COMMENT recheck cannot add a new Blocker");
  }
  // A true replay must not depend on mutable scope steps or capability changes.
  // Directory HTTP calls run before any database locks, and only for new writes.
  const prior = deferrals.length ? await prisma.agentTaskReview.findUnique({
    where: { taskId_actorType_actorId_idempotencyKey: {
      taskId: task.id, actorType: actor.actorType, actorId: actor.actorId, idempotencyKey: input.idempotencyKey,
    } }, select: { id: true },
  }) : null;
  const coordinators = deferrals.length && !prior ? await loadScopeCoordinators() : null;

  try {
    return await prisma.$transaction(async (tx) => {
      // The lock serializes every recheck of this r1, so the replay lookup
      // and the one-r2 check below cannot race a concurrent writer.
      if (!(await lockReview(tx, task.id, r1Id))) throw new ReviewRuleError(404, "review_not_found", "No such review on this task");
      const r1 = await tx.agentTaskReview.findUniqueOrThrow({
        where: { id: r1Id }, include: { ...FINDINGS_INCLUDE, recheckedBy: { select: { id: true } } },
      });
      // TASK-3035: the recheck chain is the rechecked review and its ancestors
      // by rechecksReviewId. Resolutions, deferrals and the approving-Blocker
      // rule cover the same reviewer's findings across the whole chain.
      const chainFindings = [...r1.findings];
      for (let ancestorId = r1.rechecksReviewId, seenIds = new Set([r1.id]); ancestorId && !seenIds.has(ancestorId);) {
        seenIds.add(ancestorId);
        const ancestor = await tx.agentTaskReview.findUnique({ where: { id: ancestorId }, include: FINDINGS_INCLUDE });
        if (!ancestor || ancestor.taskId !== task.id) break;
        if (ancestor.actorType === r1.actorType && ancestor.actorId === r1.actorId) chainFindings.push(...ancestor.findings);
        ancestorId = ancestor.rechecksReviewId;
      }
      const prepared = await Promise.all(input.resolutions.map(async (resolution, index) => {
        const at = `resolutions[${index}]`;
        const finding = chainFindings.find((candidate) => candidate.id === resolution.findingId);
        if (!finding) throw new ReviewRuleError(400, "finding_not_in_review", `${at}: finding ${resolution.findingId} is not on review ${r1Id} or the reviews it rechecks`);
        checkResolutionShape(resolution, at, r1.stage);
        if (finding.severity === "BLOCKER" && resolution.resolution === "DEFERRED") {
          throw new ReviewRuleError(400, "blocker_not_deferrable", `${at}: a Blocker stays OPEN when deferred; use deferrals with a coordinator scope step`);
        }
        return { finding, columns: await resolutionColumns(tx, resolution, at) };
      }));

      const existing = await tx.agentTaskReview.findUnique({
        where: { taskId_actorType_actorId_idempotencyKey: {
          taskId: task.id, actorType: actor.actorType, actorId: actor.actorId, idempotencyKey: input.idempotencyKey,
        } },
        include: { ...FINDINGS_INCLUDE, resolvedFindings: { orderBy: { ordinal: "asc" } } },
      });
      if (existing) {
        const { resolvedFindings, ...review } = existing;
        const deferred = chainFindings.filter((finding) => storedDeferral(finding.deferral)?.deferredByReviewId === existing.id);
        const sameDeferrals = deferred.length === deferrals.length && deferrals.every((wanted) => deferred.some((finding) => {
          const stored = storedDeferral(finding.deferral)!;
          return finding.id === wanted.findingId && stored.task === wanted.task && stored.scopeStep === wanted.scopeStep;
        }));
        const same = existing.rechecksReviewId === r1Id && sameReview(review, input, { signedVia: SIGNED_VIA }) &&
          sameDeferrals && resolvedFindings.length === prepared.length &&
          prepared.every(({ finding, columns }) => resolvedFindings.some((stored) =>
            stored.id === finding.id && sameResolution(stored, columns)));
        if (!same) throw new ReviewRuleError(409, "idempotency_conflict", "Idempotency key already used for a different review");
        return { review, resolved: resolvedFindings, deferred, replayed: true };
      }

      if (r1.recheckedBy) throw new ReviewRuleError(409, "recheck_exists", "This review already has its recheck; recheck that newer round instead");
      // TASK-3035: any round's REQUEST_CHANGES can be rechecked (r2 of an r1,
      // r3 of an r2, ...); each review still takes at most one recheck.
      if (r1.round == null || r1.verdict !== "REQUEST_CHANGES") {
        throw new ReviewRuleError(409, "not_rechecked_round", "Only a REQUEST_CHANGES review can be rechecked");
      }
      if (r1.stage !== input.stage) throw new ReviewRuleError(400, "stage_mismatch", `The recheck must be a ${r1.stage} review`);
      if (r1.actorType !== "bot" || r1.actorId !== actor.actorId) {
        throw new ReviewRuleError(403, "recheck_reviewer_only", "Only the reviewer who wrote the r1 can recheck it");
      }
      if (r1.signedVia !== SIGNED_VIA) {
        throw new ReviewRuleError(409, "r1_not_signed", "The r1 was not recorded from a verified signed turn, so it cannot be rechecked");
      }
      const preparedDeferrals = [];
      for (const deferral of deferrals) {
        const finding = chainFindings.find((candidate) => candidate.id === deferral.findingId);
        if (!finding || finding.severity !== "BLOCKER") {
          throw new ReviewRuleError(400, "invalid_deferral_finding", "Deferrals name only Blockers on the rechecked review or the reviews it rechecks");
        }
        if (finding.resolution !== "OPEN" || finding.deferral !== null) {
          throw new ReviewRuleError(409, "finding_already_deferred", "A deferral requires an undeferred OPEN Blocker");
        }
        preparedDeferrals.push(await prepareDeferral(tx, task.id, deferral, coordinators));
      }
      if (input.verdict === "APPROVE" || input.verdict === "APPROVE_WITH_CHANGES" || input.verdict === "COMMENT") {
        // TASK-3035: a Blocker already closed (e.g. by the reviewer's later
        // standalone APPROVE) needs no resolution here.
        const covered = new Set(prepared.map(({ finding }) => finding.id));
        if (input.verdict === "COMMENT") deferrals.forEach((deferral) => covered.add(deferral.findingId));
        const missing = chainFindings.filter((finding) => finding.severity === "BLOCKER" && finding.resolution === "OPEN" && !covered.has(finding.id)).map((finding) => finding.id);
        if (missing.length) {
          throw new ReviewRuleError(400, "blockers_unresolved",
            input.verdict === "COMMENT" ? "A COMMENT recheck must resolve or explicitly defer every open Blocker in its recheck chain"
              : "An approving recheck must resolve every open Blocker in its recheck chain",
            { findingIds: missing });
        }
      }
      // Every resolution in an r2 is written by that r2. A finding resolved
      // earlier (an author's "fixed in <sha>" on a Nit) is refused rather than
      // kept as a no-op: its resolvedByReviewId stays null, so a replay of
      // this r2 could not find it and would report a false conflict.
      const preResolved = prepared.filter(({ finding }) => finding.resolution !== "OPEN").map(({ finding }) => finding.id);
      if (preResolved.length) {
        throw new ReviewRuleError(409, "finding_already_resolved", "A recheck resolves only OPEN findings; drop the ones already resolved", { findingIds: preResolved });
      }

      const created = await tx.agentTaskReview.create({
        data: {
          taskId: task.id, actorType: actor.actorType, actorId: actor.actorId,
          stage: input.stage, verdict: input.verdict, body: input.body,
          targetRevision: input.targetRevision ?? null, idempotencyKey: input.idempotencyKey,
          round: r1.round + 1, rechecksReviewId: r1Id, signedVia: SIGNED_VIA,
          ...provenanceColumns(input.provenance),
          ...(input.findings?.length && { findings: { create: input.findings.map((finding, index) => ({
            ordinal: index + 1, severity: finding.severity, title: finding.title, detail: finding.detail,
            file: finding.file ?? null, line: finding.line ?? null, failureScenario: finding.failureScenario ?? null,
          })) } }),
        },
        include: FINDINGS_INCLUDE,
      });
      const now = new Date();
      const resolved: AgentTaskReviewFinding[] = [];
      for (const { finding, columns } of prepared) {
        // Under the r1 lock every prepared finding is OPEN, so each write lands.
        const { finding: stored, changed } = await writeResolution(tx, finding, columns, { reviewId: created.id, actor }, now);
        if (!changed) throw new ReviewRuleError(409, "finding_already_resolved", `Finding ${finding.id} is already ${stored.resolution}`);
        resolved.push(stored);
      }
      const deferred: AgentTaskReviewFinding[] = [];
      for (const snapshot of preparedDeferrals) {
        await writeDeferral(tx, { ...snapshot, deferredByReviewId: created.id, deferredAt: now.toISOString() });
        deferred.push(await tx.agentTaskReviewFinding.findUniqueOrThrow({ where: { id: snapshot.findingId } }));
      }
      await tx.agentActivity.create({
        data: {
          type: "task.review_added", actorType: actor.actorType, actorId: actor.actorId,
          taskId: task.id, projectId: task.projectId,
          meta: {
            reviewId: created.id, stage: created.stage, verdict: created.verdict, findings: created.findings.length,
            round: r1.round + 1, rechecksReviewId: r1Id, resolved: resolved.map((finding) => ({ id: finding.id, resolution: finding.resolution })),
            deferred: deferred.map((finding) => finding.id),
          },
        },
      });
      return { review: created, resolved, deferred, replayed: false };
    });
  } catch (error) {
    // The r1 lock makes this unreachable for rechecks of one r1; a unique
    // violation still means another write already holds the slot.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ReviewRuleError(409, "recheck_exists", "This review already has its recheck; recheck that newer round instead");
    }
    throw error;
  }
}

export type ResolveFindingInput = Omit<ResolutionInput, "findingId"> & { provenance?: { provenance?: string | null } };

/**
 * Resolve one non-Blocker finding outside a review (DESIGN r2 §5): the
 * author's "fixed in <sha>" or "deferred to TASK-N". A Blocker is resolved
 * only by the reviewer's r2.
 */
export async function resolveFinding(
  task: TaskRef, actor: Actor, reviewId: string, findingId: string, input: ResolveFindingInput,
): Promise<{ finding: AgentTaskReviewFinding; replayed: boolean }> {
  requireSignedTurn(input);
  return prisma.$transaction(async (tx) => {
    if (!(await lockReview(tx, task.id, reviewId))) throw new ReviewRuleError(404, "review_not_found", "No such review on this task");
    const review = await tx.agentTaskReview.findUniqueOrThrow({ where: { id: reviewId }, select: { actorType: true, actorId: true, stage: true } });
    checkResolutionShape({ ...input, findingId }, "resolution", review.stage);
    const finding = await tx.agentTaskReviewFinding.findFirst({ where: { id: findingId, reviewId } });
    if (!finding) throw new ReviewRuleError(404, "finding_not_found", "No such finding on this review");
    if (finding.severity === "BLOCKER") {
      throw new ReviewRuleError(409, "blocker_requires_recheck", "A Blocker is resolved only by the reviewer's recheck");
    }
    if (input.resolution === "WITHDRAWN" && (review.actorType !== actor.actorType || review.actorId !== actor.actorId)) {
      throw new ReviewRuleError(403, "withdraw_reviewer_only", "Only the reviewer can withdraw a finding");
    }
    const columns = await resolutionColumns(tx, { ...input, findingId }, "resolution");
    const { finding: stored, changed } = await writeResolution(tx, finding, columns, { reviewId: null, actor }, new Date());
    if (changed) {
      await tx.agentActivity.create({
        data: {
          type: "task.review_finding_resolved", actorType: actor.actorType, actorId: actor.actorId,
          taskId: task.id, projectId: task.projectId,
          meta: { reviewId, findingId, severity: stored.severity, resolution: stored.resolution },
        },
      });
    }
    return { finding: stored, replayed: !changed };
  });
}
