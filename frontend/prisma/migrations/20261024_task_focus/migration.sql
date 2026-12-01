-- TASK-1380: task focus, the ordered list of work to do next.
-- Generated with `prisma migrate diff` from a database built from the prior
-- migrations to schema.prisma. The generated DROP INDEX for the AgentTask HNSW
-- indexes is intentionally omitted: Prisma cannot model pgvector HNSW, so it
-- always reports them as drift. The baseline owns them and tenants must keep them.
--
-- Additive and backward-compatible: both columns are nullable with no default,
-- so existing rows start unfocused and older app builds never select them.

-- AlterTable
ALTER TABLE "AgentTask" ADD COLUMN     "focusRank" INTEGER,
ADD COLUMN     "focusedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "AgentTask_focusRank_idx" ON "AgentTask"("focusRank");
