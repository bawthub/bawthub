-- TASK-1615 slice 2: review rounds, the signed-review trust marker and
-- finding resolutions. Generated with `prisma migrate diff` from a database
-- built from the prior migrations to schema.prisma. The generated DROP INDEX
-- for the AgentTask HNSW indexes is intentionally omitted: Prisma cannot model
-- pgvector HNSW, so it always reports them as drift. The baseline owns them
-- and tenants must keep them.
--
-- Additive: two new enums, nullable columns on AgentTaskReview, and columns on
-- AgentTaskReviewFinding that are nullable or carry the constant default
-- 'OPEN' (metadata-only on PostgreSQL 11+). One unique index on a column that
-- is null in every existing row, and three new foreign keys. No statement
-- reads or rewrites existing rows. Older app builds never name these columns,
-- so a row they write keeps signedVia null and can never be rechecked.

-- CreateEnum
CREATE TYPE "AgentTaskReviewSignedVia" AS ENUM ('INTERNAL_SIGNED');

-- CreateEnum
CREATE TYPE "AgentTaskReviewFindingResolution" AS ENUM ('OPEN', 'FIXED', 'DEFERRED', 'WITHDRAWN');

-- AlterTable
ALTER TABLE "AgentTaskReview" ADD COLUMN     "rechecksReviewId" TEXT,
ADD COLUMN     "round" INTEGER,
ADD COLUMN     "signedVia" "AgentTaskReviewSignedVia";

-- AlterTable
ALTER TABLE "AgentTaskReviewFinding" ADD COLUMN     "resolution" "AgentTaskReviewFindingResolution" NOT NULL DEFAULT 'OPEN',
ADD COLUMN     "resolutionNote" TEXT,
ADD COLUMN     "resolutionRevision" TEXT,
ADD COLUMN     "resolutionTaskId" TEXT,
ADD COLUMN     "resolvedAt" TIMESTAMP(3),
ADD COLUMN     "resolvedByActorId" TEXT,
ADD COLUMN     "resolvedByActorType" TEXT,
ADD COLUMN     "resolvedByReviewId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "AgentTaskReview_rechecksReviewId_key" ON "AgentTaskReview"("rechecksReviewId");

-- AddForeignKey
ALTER TABLE "AgentTaskReview" ADD CONSTRAINT "AgentTaskReview_rechecksReviewId_fkey" FOREIGN KEY ("rechecksReviewId") REFERENCES "AgentTaskReview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentTaskReviewFinding" ADD CONSTRAINT "AgentTaskReviewFinding_resolutionTaskId_fkey" FOREIGN KEY ("resolutionTaskId") REFERENCES "AgentTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentTaskReviewFinding" ADD CONSTRAINT "AgentTaskReviewFinding_resolvedByReviewId_fkey" FOREIGN KEY ("resolvedByReviewId") REFERENCES "AgentTaskReview"("id") ON DELETE SET NULL ON UPDATE CASCADE;
