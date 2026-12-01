-- TASK-1422: "Where to look" check links, required for REVIEW from bots.
-- Generated with `prisma migrate diff` from a database built from the prior
-- migrations to schema.prisma. The generated DROP INDEX for the AgentTask HNSW
-- indexes is intentionally omitted: Prisma cannot model pgvector HNSW, so it
-- always reports them as drift. The baseline owns them and tenants must keep them.
--
-- Additive and backward-compatible: the column defaults to an empty JSON array,
-- so existing rows start with no links and older app builds never select it.

-- AlterTable
ALTER TABLE "AgentTask" ADD COLUMN     "checkLinks" JSONB NOT NULL DEFAULT '[]';
