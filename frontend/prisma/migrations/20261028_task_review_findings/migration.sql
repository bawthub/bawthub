-- TASK-1615: structured findings on review records (slice 1: storage and
-- display). Generated with `prisma migrate diff` from a database built from
-- the prior migrations to schema.prisma. The generated DROP INDEX for the
-- AgentTask HNSW indexes is intentionally omitted: Prisma cannot model
-- pgvector HNSW, so it always reports them as drift. The baseline owns them
-- and tenants must keep them.
--
-- Additive: one new enum and one new table with a cascade FK to
-- AgentTaskReview. No existing table is altered, and older app builds never
-- select the relation.

-- CreateEnum
CREATE TYPE "AgentTaskReviewFindingSeverity" AS ENUM ('BLOCKER', 'SHOULD_FIX', 'NIT', 'QUESTION', 'PRE_EXISTING');

-- CreateTable
CREATE TABLE "AgentTaskReviewFinding" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "severity" "AgentTaskReviewFindingSeverity" NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "file" TEXT,
    "line" INTEGER,
    "failureScenario" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentTaskReviewFinding_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgentTaskReviewFinding_reviewId_ordinal_key" ON "AgentTaskReviewFinding"("reviewId", "ordinal");

-- AddForeignKey
ALTER TABLE "AgentTaskReviewFinding" ADD CONSTRAINT "AgentTaskReviewFinding_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "AgentTaskReview"("id") ON DELETE CASCADE ON UPDATE CASCADE;
