/**
 * Task embedding reconciler + semantic search (TASK-417).
 *
 * Self-healing by design (per Loopy): staleness is DERIVED from row state, never
 * tracked by a flag. `embeddingTextHash` stores sha256 of the exact text that
 * produced the vectors; a row is stale iff that hash != sha256(current text).
 * So a missed nudge, a failed embed, or a dumb writer all converge on the next
 * reconcile, and a no-op write costs nothing.
 *
 *   embedding         = embed(title + '\n' + description)   — combined intent
 *   responseEmbedding = embed(response)                     — completed-task write-ups
 *   embeddingTextHash = sha256(title \n description \x1f response)   — staleness key
 *
 * The nudge (wired into TASK-433's afterTaskWrite hook) is a pure, stateless,
 * fire-and-forget "wake up" — it never blocks the task write and carries no
 * state. Concurrency is bounded two ways: an in-process guard avoids spawning
 * redundant passes under write bursts, and a Postgres advisory xact-lock makes
 * concurrent reconciles across processes a no-op (the loser skips immediately).
 */

import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { embedTexts } from "./embeddings";
import { onAfterTaskWrite, type TaskWriteEvent } from "./taskWrites/handler";
import { taskTextSearchOr } from "./taskTextSearch";

// Advisory-lock key for the reconciler (namespaced to TASK-417). Any bigint
// works as long as it's unique across advisory-lock users in this DB.
const RECONCILE_LOCK_KEY = 417_000_417n;

// Field separator between description and response in the hash input. \x1f
// (unit separator) is a valid text byte that won't appear in task prose — NOT
// \x00, which Postgres text cannot hold (so it stays comparable in SQL).
const SEP = "\x1f";

// Max rows a single reconcile pass will (re)embed. Bounds the transaction so it
// never holds a connection unreasonably long; the caller loops for backfill.
const DEFAULT_BATCH = 200;

// ── Text + hash derivation (JS side — must byte-match the SQL expression) ──

function contentText(title: string, description: string | null): string {
  return `${title}\n${description ?? ""}`;
}

function hashInput(title: string, description: string | null, response: string | null): string {
  return `${title}\n${description ?? ""}${SEP}${response ?? ""}`;
}

function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

/**
 * SQL expression computing the same hash as `sha256Hex(hashInput(...))` for a
 * row, so the stale-row query can filter server-side without pulling every row.
 * `sha256()` is built-in (PG 14+); `convert_to(..., 'UTF8')` gives the same
 * bytes Node hashes with 'utf8'.
 */
const SQL_HASH_EXPR = Prisma.sql`encode(sha256(convert_to(
  "title" || E'\n' || coalesce("description", '') || E'\x1f' || coalesce("response", ''),
  'UTF8')), 'hex')`;

function toVectorLiteral(vec: number[]): string {
  return `[${vec.join(",")}]`;
}

// ── Reconciler ────────────────────────────────────────────────────────────

interface StaleRow {
  id: string;
  title: string;
  description: string | null;
  response: string | null;
}

export interface ReconcileResult {
  /** false = another reconcile holds the lock; we did nothing. */
  locked: boolean;
  /** rows successfully (re)embedded this pass. */
  processed: number;
  /** stale rows that remain (caller may loop). */
  remaining: number;
}

let inProcessReconciling = false;

/**
 * Run one bounded reconcile pass: (re)embed up to `limit` stale tasks. Guarded
 * by a Postgres advisory xact-lock (cross-process) and an in-process flag.
 * Returns counts; the admin/backfill caller loops until `remaining === 0`.
 */
export async function reconcileTaskEmbeddings(
  { limit = DEFAULT_BATCH }: { limit?: number } = {},
): Promise<ReconcileResult> {
  if (inProcessReconciling) return { locked: false, processed: 0, remaining: 0 };
  inProcessReconciling = true;
  try {
    return await prisma.$transaction(
      async (tx) => {
        const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(${RECONCILE_LOCK_KEY}) AS locked`;
        if (!locked) return { locked: false, processed: 0, remaining: 0 };

        const rows = await tx.$queryRaw<StaleRow[]>`
          SELECT "id", "title", "description", "response"
          FROM "AgentTask"
          WHERE "status" <> 'DELETED'
            AND "embeddingTextHash" IS DISTINCT FROM ${SQL_HASH_EXPR}
          ORDER BY "updatedAt" DESC
          LIMIT ${limit}`;

        if (rows.length === 0) return { locked: true, processed: 0, remaining: 0 };

        // Batch the embed calls: one for all content vectors, one for the
        // subset with a non-empty response.
        const contentVecs = await embedTexts(rows.map((r) => contentText(r.title, r.description)));
        if (!contentVecs) {
          // Embed service down — leave rows stale, retry next pass.
          return { locked: true, processed: 0, remaining: rows.length };
        }

        const respIdx: number[] = [];
        const respTexts: string[] = [];
        rows.forEach((r, i) => {
          if (r.response && r.response.trim()) {
            respIdx.push(i);
            respTexts.push(r.response);
          }
        });
        const respVecs = respTexts.length ? await embedTexts(respTexts) : [];
        if (respVecs === null) return { locked: true, processed: 0, remaining: rows.length };

        const respVecByRow = new Map<number, number[]>();
        respIdx.forEach((rowI, k) => respVecByRow.set(rowI, respVecs[k]));

        let processed = 0;
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          const emb = toVectorLiteral(contentVecs[i]);
          const rvec = respVecByRow.get(i);
          const hash = sha256Hex(hashInput(r.title, r.description, r.response));
          const respAssign = rvec
            ? Prisma.sql`${toVectorLiteral(rvec)}::vector`
            : Prisma.sql`NULL`;
          await tx.$executeRaw`
            UPDATE "AgentTask"
            SET "embedding" = ${emb}::vector,
                "responseEmbedding" = ${respAssign},
                "embeddingTextHash" = ${hash},
                "embeddingUpdatedAt" = now()
            WHERE "id" = ${r.id}`;
          processed++;
        }

        // Cheap remaining-count so the backfill loop knows to continue.
        const [{ remaining }] = await tx.$queryRaw<{ remaining: bigint }[]>`
          SELECT count(*)::bigint AS remaining
          FROM "AgentTask"
          WHERE "status" <> 'DELETED'
            AND "embeddingTextHash" IS DISTINCT FROM ${SQL_HASH_EXPR}`;

        return { locked: true, processed, remaining: Number(remaining) };
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
  } finally {
    inProcessReconciling = false;
  }
}

/**
 * Stateless "wake up" wired into TASK-433's afterTaskWrite hook. Fire-and-forget
 * so the task write is never blocked by embedding work; correctness comes from
 * the reconciler's hash check, not from anything this call passes.
 */
export function nudgeTaskEmbeddings(_event: TaskWriteEvent): void {
  void reconcileTaskEmbeddings().catch((err) => {
    console.error("[taskEmbeddings] nudge reconcile failed", err);
  });
}

// Wire the nudge into TASK-433's post-commit hook. Registered once at module
// load; the task routes import this module at server boot, so any task
// create/patch/regenerate/soft-delete triggers a reconcile pass.
onAfterTaskWrite(nudgeTaskEmbeddings);

/** Run reconcile passes until no stale rows remain (admin backfill). */
export async function backfillTaskEmbeddings(): Promise<{ processed: number; passes: number }> {
  let processed = 0;
  let passes = 0;
  for (;;) {
    const r = await reconcileTaskEmbeddings();
    passes++;
    processed += r.processed;
    if (!r.locked) break; // someone else is reconciling
    if (r.remaining === 0 || r.processed === 0) break;
  }
  return { processed, passes };
}

// ── Semantic search ─────────────────────────────────────────────────────────

export interface SemanticSearchRow {
  id: string;
  shortId: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  projectId: string | null;
  score: number; // cosine similarity in [-1,1], higher = closer
}

export interface SemanticSearchResult {
  mode: "semantic" | "keyword";
  results: SemanticSearchRow[];
}

/**
 * Semantic search over tasks: embed the query, rank by cosine similarity across
 * BOTH the content and response vectors (best of the two). Falls back to a
 * keyword (ILIKE) scan when the embed service is unavailable, so search always
 * returns something useful.
 */
export async function searchTasksSemantic(
  query: string,
  { limit = 20 }: { limit?: number } = {},
): Promise<SemanticSearchResult> {
  const trimmed = query.trim();
  if (!trimmed) return { mode: "semantic", results: [] };

  const qvec = (await embedTexts([trimmed]))?.[0] ?? null;
  if (!qvec) return { mode: "keyword", results: await keywordSearch(trimmed, limit) };

  const vec = toVectorLiteral(qvec);
  const rows = await prisma.$queryRaw<Array<Omit<SemanticSearchRow, "score"> & { distance: number }>>`
    SELECT "id", "shortId", "title", "description", "status", "priority", "projectId",
      LEAST(
        "embedding" <=> ${vec}::vector,
        COALESCE("responseEmbedding" <=> ${vec}::vector, 2)
      ) AS distance
    FROM "AgentTask"
    WHERE "status" <> 'DELETED' AND "embedding" IS NOT NULL
    ORDER BY distance ASC
    LIMIT ${limit}`;

  return {
    mode: "semantic",
    results: rows.map(({ distance, ...r }) => ({ ...r, score: 1 - distance })),
  };
}

/** Keyword fallback — shares the GET /tasks `q` field set via taskTextSearchOr. */
async function keywordSearch(query: string, limit: number): Promise<SemanticSearchRow[]> {
  const rows = await prisma.agentTask.findMany({
    where: {
      status: { not: "DELETED" },
      OR: taskTextSearchOr(query),
    },
    orderBy: { updatedAt: "desc" },
    take: limit,
    select: {
      id: true, shortId: true, title: true, description: true,
      status: true, priority: true, projectId: true,
    },
  });
  return rows.map((r) => ({ ...r, status: String(r.status), priority: String(r.priority), score: 0 }));
}
