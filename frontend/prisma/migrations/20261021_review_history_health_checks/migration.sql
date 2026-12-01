-- Tenant catch-up for schema changes made after 20261017_tenant_baseline:
--   TASK-1147 AgentTaskReview (attributed review history)
--   TASK-1182 HealthCheck + BotReplyNotification.severity
-- Generated with `prisma migrate diff` from the baseline to schema.prisma.
-- The generated DROP INDEX for the AgentTask HNSW indexes is intentionally
-- omitted: Prisma cannot model pgvector HNSW, so it always reports them as
-- drift. The baseline owns them and tenants must keep them.

-- CreateEnum
CREATE TYPE "NotificationSeverity" AS ENUM ('INFO', 'WARNING', 'CRITICAL');

-- CreateEnum
CREATE TYPE "AgentTaskReviewStage" AS ENUM ('DESIGN', 'IMPLEMENTATION');

-- CreateEnum
CREATE TYPE "AgentTaskReviewVerdict" AS ENUM ('APPROVE', 'APPROVE_WITH_CHANGES', 'REQUEST_CHANGES', 'COMMENT');

-- CreateEnum
CREATE TYPE "AgentTaskReviewSource" AS ENUM ('DIRECT', 'IMPORTED');

-- AlterTable
ALTER TABLE "BotReplyNotification" ADD COLUMN     "severity" "NotificationSeverity" NOT NULL DEFAULT 'INFO';

-- CreateTable
CREATE TABLE "AgentTaskReview" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "actorType" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "stage" "AgentTaskReviewStage" NOT NULL,
    "verdict" "AgentTaskReviewVerdict" NOT NULL,
    "body" TEXT NOT NULL,
    "targetRevision" TEXT,
    "source" "AgentTaskReviewSource" NOT NULL DEFAULT 'DIRECT',
    "sourceNote" TEXT,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentTaskReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HealthCheck" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "group" TEXT NOT NULL DEFAULT 'General',
    "kind" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "config" JSONB NOT NULL DEFAULT '{}',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "critical" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HealthCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentTaskReview_taskId_createdAt_id_idx" ON "AgentTaskReview"("taskId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AgentTaskReview_taskId_actorType_actorId_idempotencyKey_key" ON "AgentTaskReview"("taskId", "actorType", "actorId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "HealthCheck_slug_key" ON "HealthCheck"("slug");

-- AddForeignKey
ALTER TABLE "AgentTaskReview" ADD CONSTRAINT "AgentTaskReview_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
