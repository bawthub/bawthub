-- TASK-1380: archive finished tasks off the board Done lane.
-- Generated with `prisma migrate diff` from a database built from the prior
-- migrations to schema.prisma. The generated DROP INDEX for the AgentTask HNSW
-- indexes is intentionally omitted: Prisma cannot model pgvector HNSW, so it
-- always reports them as drift. The baseline owns them and tenants must keep them.
--
-- Additive and backward-compatible: the column is nullable with no default,
-- so existing rows start unarchived and older app builds never select it.
-- No index: the board filters the grid it already loads.

-- AlterTable
ALTER TABLE "AgentTask" ADD COLUMN     "archivedAt" TIMESTAMP(3);
