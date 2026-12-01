-- TASK-417: task semantic search — pgvector columns + HNSW indexes.
--
-- Applied MANUALLY via psql (`pgq bawthub -f prisma/sql/2026_07_08_task_embeddings.sql`),
-- NOT `prisma migrate`. Prisma treats these as `Unsupported("vector(384)")` and
-- will not manage their DDL (see schema.prisma, postgresqlExtensions preview).
-- Idempotent: safe to re-run.
--
-- Design (per TASK-417, confirmed with Loopy):
--   * embedding          = embed(title || '\n' || description) — combined intent vector
--   * responseEmbedding  = embed(response) — completed-task write-ups are searchable
--   * embeddingTextHash  = sha256 of the exact text that produced the vectors;
--                          staleness is DERIVED (embedding IS NULL OR hash mismatch),
--                          so a missed nudge / failed embed / no-op write self-heals.
--   * embeddingUpdatedAt = last successful (re)embed timestamp.

CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE "AgentTask"
  ADD COLUMN IF NOT EXISTS "embedding"          vector(384),
  ADD COLUMN IF NOT EXISTS "responseEmbedding"  vector(384),
  ADD COLUMN IF NOT EXISTS "embeddingTextHash"  text,
  ADD COLUMN IF NOT EXISTS "embeddingUpdatedAt" timestamptz;

-- HNSW cosine indexes. Fast to build on empty columns; vector_cosine_ops matches
-- the `<=>` cosine-distance operator used by the semantic search endpoint.
CREATE INDEX IF NOT EXISTS "AgentTask_embedding_hnsw"
  ON "AgentTask" USING hnsw ("embedding" vector_cosine_ops);

CREATE INDEX IF NOT EXISTS "AgentTask_responseEmbedding_hnsw"
  ON "AgentTask" USING hnsw ("responseEmbedding" vector_cosine_ops);
