-- TASK-1249: model provenance on review records, resolved by llm-bawt from the
-- reviewer's signed turn and written once at create. Generated with
-- `prisma migrate diff` from a database built from the prior migrations to
-- schema.prisma. The generated DROP INDEX for the AgentTask HNSW indexes is
-- intentionally omitted: Prisma cannot model pgvector HNSW, so it always
-- reports them as drift. The baseline owns them and tenants must keep them.
--
-- Additive and backward-compatible: every column is nullable, and the array
-- defaults to empty, so existing rows read as "not recorded" and older app
-- builds never select them.

-- AlterTable
ALTER TABLE "AgentTaskReview" ADD COLUMN     "authorModel" TEXT,
ADD COLUMN     "authorProvider" TEXT,
ADD COLUMN     "crossProvider" BOOLEAN,
ADD COLUMN     "provenance" TEXT,
ADD COLUMN     "provenanceNotes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "requesterBotId" TEXT,
ADD COLUMN     "requesterModel" TEXT,
ADD COLUMN     "reviewerModel" TEXT,
ADD COLUMN     "reviewerProvider" TEXT;
