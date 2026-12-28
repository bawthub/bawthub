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
 * The nudge (wired into TASK-433's afterTaskWrite hook) names the task that
 * changed and is fire-and-forget: it never blocks the task write. Only those
 * tasks are checked, except on the first run after boot, which checks them all
 * and so picks up whatever an earlier process left undone.
 *
 * Vectors are computed with no transaction or lock held. Each row is written
 * only if its text is still the text that was embedded, so two processes, or
 * an edit made meanwhile, can never leave a vector for the wrong text.
 */

import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { embedTexts } from "./embeddings";
import { onAfterTaskWrite, type TaskWriteEvent } from "./taskWrites/handler";
import { taskTextSearchOr } from "./taskTextSearch";

// Field separator between description and response in the hash input. \x1f
// (unit separator) is a valid text byte that won't appear in task prose — NOT
// \x00, which Postgres text cannot hold (so it stays comparable in SQL).
const SEP = "\x1f";

// Max rows a single reconcile pass will (re)embed; callers loop for more.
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
  /** rows (re)embedded this pass. */
  processed: number;
  /** stale rows may remain: the pass was full, or the embed service is down. */
  more: boolean;
}

/**
 * Run one bounded reconcile pass: (re)embed up to `limit` stale tasks, looking
 * only at `ids` when given and at every task otherwise.
 */
export async function reconcileTaskEmbeddings(
  { limit = DEFAULT_BATCH, ids }: { limit?: number; ids?: string[] } = {},
): Promise<ReconcileResult> {
  const only = ids ? Prisma.sql`AND "id" = ANY(${ids}::text[])` : Prisma.empty;
  const rows = await prisma.$queryRaw<StaleRow[]>`
    SELECT "id", "title", "description", "response"
    FROM "AgentTask"
    WHERE "status" <> 'DELETED' ${only}
      AND "embeddingTextHash" IS DISTINCT FROM ${SQL_HASH_EXPR}
    ORDER BY "updatedAt" DESC
    LIMIT ${limit}`;
  if (rows.length === 0) return { processed: 0, more: false };

  // Batch the embed calls: one for all content vectors, one for the subset
  // with a non-empty response. Null means the embed service is down: leave the
  // rows stale for a later pass.
  const contentVecs = await embedTexts(rows.map((r) => contentText(r.title, r.description)));
  if (!contentVecs) return { processed: 0, more: true };
  const withResponse = rows.filter((r) => r.response?.trim());
  const respVecs = withResponse.length ? await embedTexts(withResponse.map((r) => r.response!)) : [];
  if (!respVecs) return { processed: 0, more: true };
  const respVecById = new Map(withResponse.map((r, i) => [r.id, respVecs[i]]));

  let processed = 0;
  for (const [i, r] of rows.entries()) {
    const rvec = respVecById.get(r.id);
    const response = rvec ? toVectorLiteral(rvec) : null;
    const hash = sha256Hex(hashInput(r.title, r.description, r.response));
    processed += await prisma.$executeRaw`
      UPDATE "AgentTask"
      SET "embedding" = ${toVectorLiteral(contentVecs[i])}::vector,
          "responseEmbedding" = ${response}::vector,
          "embeddingTextHash" = ${hash},
          "embeddingUpdatedAt" = now()
      WHERE "id" = ${r.id} AND ${SQL_HASH_EXPR} = ${hash}`;
  }
  return { processed, more: rows.length === limit };
}

/** Run passes over every task until no stale rows remain. `more` = gave up early. */
export async function backfillTaskEmbeddings(): Promise<ReconcileResult & { passes: number }> {
  let processed = 0;
  for (let passes = 1; ; passes++) {
    const pass = await reconcileTaskEmbeddings();
    processed += pass.processed;
    if (!pass.more || pass.processed === 0) return { processed, passes, more: pass.more };
  }
}

// ── Nudge ─────────────────────────────────────────────────────────────────

const pendingIds = new Set<string>();
let fullPassDue = true;
let draining = false;

async function drainPending(): Promise<void> {
  draining = true;
  try {
    if (fullPassDue) {
      fullPassDue = (await backfillTaskEmbeddings()).more;
      if (fullPassDue) return;
    }
    while (pendingIds.size > 0) {
      // Taken out before reading the rows, so a write landing mid-pass puts its
      // id back and is checked again. Put back here if the pass didn't finish.
      const ids = [...pendingIds].slice(0, DEFAULT_BATCH);
      ids.forEach((id) => pendingIds.delete(id));
      let done = false;
      try {
        const { processed, more } = await reconcileTaskEmbeddings({ ids });
        done = processed > 0 || !more;
      } finally {
        if (!done) ids.forEach((id) => pendingIds.add(id));
      }
      if (!done) return;
    }
  } finally {
    draining = false;
  }
}

/**
 * afterTaskWrite hook: check this task's vectors soon. Fire-and-forget. If the
 * embed service is down the ids stay pending and the next write retries them.
 */
export function nudgeTaskEmbeddings({ taskId }: TaskWriteEvent): void {
  pendingIds.add(taskId);
  if (draining) return;
  void drainPending().catch((err) => {
    console.error("[taskEmbeddings] nudge reconcile failed", err);
  });
}

// Registered once at module load; the task routes import this module at server
// boot, so every task create/patch/regenerate/soft-delete nudges.
onAfterTaskWrite(nudgeTaskEmbeddings);

// ── Semantic search ─────────────────────────────────────────────────────────

export interface SemanticSearchRow {
  id: string;
  shortId: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  projectId: string | null;
  score: number; // cosine similarity in [-1,1], higher = closer in meaning
}

export interface SemanticSearchResult {
  mode: "semantic" | "keyword";
  results: SemanticSearchRow[];
}

// How many of the closest tasks by meaning are put in order by their words too.
const RERANK_POOL = 100;
// Reciprocal rank fusion: a higher number flattens the lead of the first places.
const RANK_DAMPING = 10;
// PostgreSQL refuses a tsvector over 1 MB, so very long text is read in part.
const MAX_WORD_CHARS = 100_000;

/**
 * Semantic search over tasks: embed the query and take the closest tasks by
 * cosine similarity across BOTH the content and response vectors (best of the
 * two), then order those by meaning and by shared words together. A long
 * question's vector is vague, so the right task is often close but not first;
 * the words it shares, rare ones most and title ones most, settle the order
 * (TASK-4512). So results are not sorted by `score`. Falls back to a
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
    WITH near AS MATERIALIZED (
      SELECT "id", distance, row_number() OVER (ORDER BY distance, "id") AS place
      FROM (
        SELECT "id", LEAST(
          "embedding" <=> ${vec}::vector,
          COALESCE("responseEmbedding" <=> ${vec}::vector, 2)
        ) AS distance
        FROM "AgentTask"
        WHERE "status" <> 'DELETED' AND "embedding" IS NOT NULL
        ORDER BY distance, "id"
        LIMIT ${Math.max(limit, RERANK_POOL)}
      ) closest
    ), hits AS MATERIALIZED (
      SELECT t."id", word.lexeme,
        CASE WHEN 'A' = ANY(word.weights) THEN 2 WHEN 'B' = ANY(word.weights) THEN 1 ELSE 0.5 END AS weight
      FROM near JOIN "AgentTask" t USING ("id")
      CROSS JOIN LATERAL unnest(
        setweight(to_tsvector('english', left(t."title", ${MAX_WORD_CHARS}::int)), 'A')
        || setweight(to_tsvector('english', left(coalesce(t."description", ''), ${MAX_WORD_CHARS}::int)), 'B')
        || setweight(to_tsvector('english', left(coalesce(t."response", ''), ${MAX_WORD_CHARS}::int)), 'C')
        || setweight(to_tsvector('english', left(coalesce(t."outcome", ''), ${MAX_WORD_CHARS}::int)), 'C')
      ) word
      WHERE word.lexeme = ANY(tsvector_to_array(
        to_tsvector('english', left(${trimmed}::text, ${MAX_WORD_CHARS}::int))))
    ), rarity AS (
      SELECT lexeme, ln(((SELECT count(*) FROM near) + 1) / (count(*) + 0.5)) AS idf
      FROM hits GROUP BY lexeme
    ), worded AS (
      SELECT "id", row_number() OVER (
        ORDER BY COALESCE(sum(weight * idf), 0) DESC, min(place)) AS place
      FROM near LEFT JOIN hits USING ("id") LEFT JOIN rarity USING (lexeme)
      GROUP BY "id"
    )
    SELECT t."id", t."shortId", t."title", t."description", t."status", t."priority", t."projectId",
      near.distance
    FROM near JOIN worded USING ("id") JOIN "AgentTask" t USING ("id")
    ORDER BY 1.0 / (${RANK_DAMPING}::int + near.place) + 1.0 / (${RANK_DAMPING}::int + worded.place) DESC,
      near.place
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
