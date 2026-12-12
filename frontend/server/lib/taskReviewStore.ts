import { parseFixedRevision } from "@/lib/taskReviewRevision";
import {
  Prisma, type AgentTaskReview, type AgentTaskReviewFinding, type AgentTaskReviewFindingSeverity,
  type AgentTaskReviewStage, type AgentTaskReviewVerdict,
} from "@prisma/client";
import { prisma } from "./prisma";
import { taskWhere } from "./taskLookup";
import type { Actor } from "./agentActivity";

export interface ReviewInput {
  stage: AgentTaskReviewStage;
  verdict: AgentTaskReviewVerdict;
  body: string;
  targetRevision?: string;
  idempotencyKey?: string;
  provenance?: ReviewProvenance;
  findings?: ReviewFindingInput[];
}

export type ReviewFindingSeverity = AgentTaskReviewFindingSeverity;

/** TASK-1615: one structured finding, in the order the reviewer gave it. */
export interface ReviewFindingInput {
  severity: ReviewFindingSeverity;
  title: string;
  detail: string;
  file?: string;
  line?: number;
  failureScenario?: string;
}

export type ReviewWithFindings = AgentTaskReview & { findings: AgentTaskReviewFinding[] };

// The deferred-to task's shortId rides along so the popup can show its TaskTag.
export const FINDINGS_INCLUDE = {
  findings: { orderBy: { ordinal: "asc" as const }, include: { resolutionTask: { select: { shortId: true } } } },
};

/** The comparable shape of a finding: what the caller sent, with absent optionals as null. */
export function findingKey(finding: Pick<ReviewFindingInput, "severity" | "title" | "detail"> & {
  file?: string | null; line?: number | null; failureScenario?: string | null;
}) {
  return [finding.severity, finding.title, finding.detail, finding.file ?? null, finding.line ?? null, finding.failureScenario ?? null];
}

/**
 * TASK-1249: model provenance resolved by llm-bawt from the reviewer's signed
 * turn. Write-once: stored at create and compared on idempotent replay.
 */
export interface ReviewProvenance {
  reviewerModel?: string | null;
  reviewerProvider?: string | null;
  requesterBotId?: string | null;
  requesterModel?: string | null;
  authorModel?: string | null;
  authorProvider?: string | null;
  crossProvider?: boolean | null;
  provenance?: string | null;
  provenanceNotes?: string[];
}

export const PROVENANCE_STRING_FIELDS = [
  "reviewerModel", "reviewerProvider", "requesterBotId", "requesterModel",
  "authorModel", "authorProvider", "provenance",
] as const;

/** Column values for a create, and the shape a replay must match exactly. */
export function provenanceColumns(value: ReviewProvenance | undefined) {
  const columns = Object.fromEntries(
    PROVENANCE_STRING_FIELDS.map((field) => [field, value?.[field] ?? null]),
  ) as Record<(typeof PROVENANCE_STRING_FIELDS)[number], string | null>;
  return { ...columns, crossProvider: value?.crossProvider ?? null, provenanceNotes: value?.provenanceNotes ?? [] };
}

export class ReviewConflictError extends Error {}

/** TASK-1615 slice 2 columns every review read and write now selects. */
const ROUND_COLUMNS = [["AgentTaskReview", "round"], ["AgentTaskReview", "rechecksReviewId"],
  ["AgentTaskReview", "signedVia"], ["AgentTaskReviewFinding", "resolution"], ["AgentTaskReviewFinding", "deferral"]] as const;

export interface TaskReviewSchemaStatus {
  ready: boolean;
  /** What is absent, e.g. `AgentTaskReview.reviewerModel` or `client:AgentTaskReview.round`. */
  missing: string[];
  /** Set when the check itself could not run. */
  error?: string;
}

const REVIEW_TABLES = ["AgentTaskReview", "AgentTaskReviewFinding"] as const;

/**
 * A code merge can precede db-push and Prisma generation on the live dev host.
 * Every review read and write includes findings and the slice-2 round and
 * resolution columns, so the generated client must know those columns, and the
 * database must have every column the generated client selects (TASK-1499: a
 * table that exists without one of them fails each read with P2022).
 */
const SCHEMA_STATUS_TTL_MS = 5_000;
let schemaStatus: { value: TaskReviewSchemaStatus; expiresAt: number } | undefined;
let schemaCheck: Promise<TaskReviewSchemaStatus> | undefined;

export async function getTaskReviewSchemaStatus(): Promise<TaskReviewSchemaStatus> {
  if (schemaStatus && schemaStatus.expiresAt > Date.now()) return schemaStatus.value;
  if (!schemaCheck) {
    schemaCheck = checkTaskReviewSchema().then((value) => {
      // A pending migration or transient outage must recover on the next call.
      schemaStatus = value.ready ? { value, expiresAt: Date.now() + SCHEMA_STATUS_TTL_MS } : undefined;
      return value;
    }).finally(() => { schemaCheck = undefined; });
  }
  return schemaCheck;
}

async function checkTaskReviewSchema(): Promise<TaskReviewSchemaStatus> {
  const missing: string[] = [];
  if (!prisma.agentTaskReview) missing.push("client:AgentTaskReview");
  if (!prisma.agentTaskReviewFinding) missing.push("client:AgentTaskReviewFinding");
  const enums = Prisma as unknown as Record<string, Record<string, string> | undefined>;
  const generated: Record<string, Record<string, string> | undefined> = {
    AgentTaskReview: enums.AgentTaskReviewScalarFieldEnum,
    AgentTaskReviewFinding: enums.AgentTaskReviewFindingScalarFieldEnum,
  };
  for (const [table, column] of ROUND_COLUMNS) {
    if (generated[table]?.[column] !== column) missing.push(`client:${table}.${column}`);
  }
  if (missing.length) return { ready: false, missing };
  try {
    // Models have no @map, so the client's scalar field names are the column names.
    const rows = await prisma.$queryRaw<Array<{ table: string; column: string }>>`
      SELECT table_name::text AS "table", column_name::text AS "column"
        FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name IN ('AgentTaskReview', 'AgentTaskReviewFinding')
    `;
    const present = new Set(rows.map((row) => `${row.table}.${row.column}`));
    for (const table of REVIEW_TABLES) {
      const columns = Object.values(generated[table] ?? {});
      if (!rows.some((row) => row.table === table)) { missing.push(table); continue; }
      for (const column of columns) if (!present.has(`${table}.${column}`)) missing.push(`${table}.${column}`);
    }
    return { ready: missing.length === 0, missing };
  } catch {
    return { ready: false, missing, error: "Review schema check failed" };
  }
}

export async function isTaskReviewSchemaReady(): Promise<boolean> {
  return (await getTaskReviewSchemaStatus()).ready;
}

interface ReviewCursor {
  v: 1;
  taskId: string;
  createdAt: string;
  id: string;
}

export function encodeReviewCursor(review: Pick<AgentTaskReview, "taskId" | "createdAt" | "id">): string {
  return Buffer.from(JSON.stringify({
    v: 1, taskId: review.taskId, createdAt: review.createdAt.toISOString(), id: review.id,
  } satisfies ReviewCursor)).toString("base64url");
}

export function decodeReviewCursor(value: string): ReviewCursor | null {
  if (value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const cursor: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!cursor || typeof cursor !== "object") return null;
    const candidate = cursor as Partial<ReviewCursor>;
    if (candidate.v !== 1 || typeof candidate.taskId !== "string" || !candidate.taskId ||
        typeof candidate.id !== "string" || !candidate.id ||
        typeof candidate.createdAt !== "string" ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(candidate.createdAt) ||
        !Number.isFinite(Date.parse(candidate.createdAt)) ||
        new Date(candidate.createdAt).toISOString() !== candidate.createdAt) return null;
    return candidate as ReviewCursor;
  } catch {
    return null;
  }
}

export async function getReviewTask(ref: string) {
  return prisma.agentTask.findUnique({
    where: taskWhere(ref), select: { id: true, projectId: true },
  });
}

export async function listTaskReviews(taskId: string, limit: number, cursor?: ReviewCursor) {
  const [rows, total] = await Promise.all([
    prisma.agentTaskReview.findMany({
      where: {
        taskId,
        ...(cursor && { OR: [
          { createdAt: { lt: new Date(cursor.createdAt) } },
          { createdAt: new Date(cursor.createdAt), id: { lt: cursor.id } },
        ] }),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      include: FINDINGS_INCLUDE,
    }),
    // The whole task's count, so the popup can say how many reviews exist
    // before every page is loaded (TASK-1616 F4).
    prisma.agentTaskReview.count({ where: { taskId } }),
  ]);
  const reviews = rows.slice(0, limit);
  return { reviews, total, nextCursor: rows.length > limit ? encodeReviewCursor(reviews[reviews.length - 1]) : null };
}

function sameFindings(existing: AgentTaskReviewFinding[], input: ReviewFindingInput[] = []): boolean {
  return existing.length === input.length &&
    existing.every((finding, index) => JSON.stringify(findingKey(finding)) === JSON.stringify(findingKey(input[index])));
}

/**
 * TASK-1615 slice 2: how a review was admitted. INTERNAL_SIGNED is set only by
 * the bearer-protected internal routes; public writes pass nothing.
 */
export interface ReviewWriteOptions {
  signedVia?: "INTERNAL_SIGNED";
}

/** Round 1 for a verdict-bearing review; COMMENT carries no round. */
export function firstRound(verdict: AgentTaskReviewVerdict): number | null {
  return verdict === "COMMENT" ? null : 1;
}

export function sameReview(existing: ReviewWithFindings, input: ReviewInput, options: ReviewWriteOptions = {}): boolean {
  // A replay through the other path (public vs internal) is a different write.
  if ((existing.signedVia ?? null) !== (options.signedVia ?? null)) return false;
  if (existing.stage !== input.stage || existing.verdict !== input.verdict ||
      existing.body !== input.body || existing.targetRevision !== (input.targetRevision ?? null)) return false;
  if (!sameFindings(existing.findings, input.findings)) return false;
  // Provenance is write-once: a replay carrying different provenance is a
  // conflict, never a silent rewrite or a silent keep.
  const stored = provenanceColumns(existing as ReviewProvenance);
  const incoming = provenanceColumns(input.provenance);
  return PROVENANCE_STRING_FIELDS.every((field) => stored[field] === incoming[field]) &&
    stored.crossProvider === incoming.crossProvider &&
    stored.provenanceNotes.length === incoming.provenanceNotes.length &&
    stored.provenanceNotes.every((note, index) => note === incoming.provenanceNotes[index]);
}

/** Close the actor's OPEN Blockers on the task's earlier reviews at `stage`. */
async function closeOwnBlockers(
  tx: Prisma.TransactionClient, taskId: string, actor: Actor & { actorId: string },
  reviewId: string, stage: ReviewInput["stage"], targetRevision: string | null,
): Promise<string[]> {
  // IMPLEMENTATION FIXED needs revision evidence, as in a recheck; DESIGN
  // FIXED may rest on the resolution note alone.
  const revision = parseFixedRevision(targetRevision ?? undefined)?.value ?? null;
  if (stage === "IMPLEMENTATION" && !revision) return [];
  const open = await tx.agentTaskReviewFinding.findMany({
    where: {
      severity: "BLOCKER", resolution: "OPEN",
      review: { taskId, actorType: actor.actorType, actorId: actor.actorId, stage, id: { not: reviewId } },
    },
    select: { id: true },
  });
  if (!open.length) return [];
  await tx.agentTaskReviewFinding.updateMany({
    where: { id: { in: open.map((f) => f.id) }, resolution: "OPEN" },
    data: {
      resolution: "FIXED", resolutionRevision: revision,
      resolutionNote: "Closed by the reviewer's later APPROVE", resolvedByReviewId: reviewId,
      resolvedByActorType: actor.actorType, resolvedByActorId: actor.actorId, resolvedAt: new Date(),
    },
  });
  return open.map((f) => f.id);
}

export async function appendTaskReview(
  task: { id: string; projectId: string | null }, actor: Actor & { actorId: string }, input: ReviewInput,
  options: ReviewWriteOptions = {},
): Promise<{ review: ReviewWithFindings; replayed: boolean }> {
  const key = input.idempotencyKey;
  const where = key ? {
    taskId_actorType_actorId_idempotencyKey: {
      taskId: task.id, actorType: actor.actorType, actorId: actor.actorId, idempotencyKey: key,
    },
  } : null;
  const existing = where ? await prisma.agentTaskReview.findUnique({ where, include: FINDINGS_INCLUDE }) : null;
  if (existing) {
    if (!sameReview(existing, input, options)) throw new ReviewConflictError("Idempotency key already used for different review content");
    return { review: existing, replayed: true };
  }
  try {
    const review = await prisma.$transaction(async (tx) => {
      const created = await tx.agentTaskReview.create({
        data: {
          taskId: task.id, actorType: actor.actorType, actorId: actor.actorId,
          stage: input.stage, verdict: input.verdict, body: input.body,
          targetRevision: input.targetRevision ?? null, idempotencyKey: key ?? null,
          round: firstRound(input.verdict),
          ...(options.signedVia && { signedVia: options.signedVia }),
          // Only a provenance-carrying write names the new columns, so plain
          // reviews keep working while a deploy waits on db-push/generate.
          ...(input.provenance && provenanceColumns(input.provenance)),
          // Only a findings-carrying write names the relation (TASK-1615).
          ...(input.findings?.length && { findings: { create: input.findings.map((finding, index) => ({
            ordinal: index + 1, severity: finding.severity, title: finding.title, detail: finding.detail,
            file: finding.file ?? null, line: finding.line ?? null, failureScenario: finding.failureScenario ?? null,
          })) } }),
        },
        include: FINDINGS_INCLUDE,
      });
      // TASK-3035: a reviewer's later signed APPROVE at the same stage closes
      // that reviewer's own open Blockers on the task, recorded as resolved
      // by this review. Other reviewers' Blockers stay open.
      const closed = input.verdict === "APPROVE" && options.signedVia === "INTERNAL_SIGNED"
        ? await closeOwnBlockers(tx, task.id, actor, created.id, input.stage, input.targetRevision ?? null)
        : [];
      // Do not use recordActivity(): it swallows failures and can commit an
      // un-audited review. Both writes succeed or both roll back.
      await tx.agentActivity.create({
        data: {
          type: "task.review_added", actorType: actor.actorType, actorId: actor.actorId,
          taskId: task.id, projectId: task.projectId,
          meta: {
            reviewId: created.id, stage: created.stage, verdict: created.verdict, findings: created.findings.length,
            ...(closed.length && { resolved: closed.map((id) => ({ id, resolution: "FIXED" })) }),
          },
        },
      });
      return created;
    });
    return { review, replayed: false };
  } catch (error) {
    if (where && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      // Concurrent retries: unique constraint arbitrates the loser. The
      // transaction rolls back its activity row before this lookup.
      const raced = await prisma.agentTaskReview.findUnique({ where, include: FINDINGS_INCLUDE });
      if (raced) {
        if (!sameReview(raced, input, options)) throw new ReviewConflictError("Idempotency key already used for different review content");
        return { review: raced, replayed: true };
      }
    }
    throw error;
  }
}
