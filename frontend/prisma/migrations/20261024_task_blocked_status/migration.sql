-- TASK-1368: BLOCKED task status + the reason it carries.
-- Generated with `prisma migrate diff` from the live database to schema.prisma.
-- The generated DROP INDEX for the AgentTask HNSW indexes is intentionally
-- omitted: Prisma cannot model pgvector HNSW, so it always reports them as
-- drift. The baseline owns them and tenants must keep them.
--
-- Additive and backward-compatible: older app builds never select the new
-- column and their status validation rejects BLOCKED. Ship the build that
-- reads BLOCKED before any row is set to it.

-- AlterEnum
ALTER TYPE "TaskStatus" ADD VALUE 'BLOCKED';

-- AlterTable
ALTER TABLE "AgentTask" ADD COLUMN     "blockedReason" TEXT;
