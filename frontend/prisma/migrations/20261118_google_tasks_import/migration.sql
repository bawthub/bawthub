-- TASK-905: Google Tasks import (connection fence, sources, links). Additive only:
-- three new tables; no existing row is read or rewritten.
-- CreateTable
CREATE TABLE "GoogleTasksConnection" (
    "id" TEXT NOT NULL DEFAULT 'google-tasks',
    "subject" TEXT,
    "generation" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleTasksConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleTasksSource" (
    "id" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "tasklistId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "mode" TEXT NOT NULL DEFAULT 'IMPORT_ONLY',
    "deliveryBotId" TEXT,
    "userId" TEXT,
    "projectId" TEXT,
    "watermark" TIMESTAMP(3),
    "baselineAt" TIMESTAMP(3),
    "generation" INTEGER NOT NULL DEFAULT 0,
    "runId" TEXT,
    "runLeaseUntil" TIMESTAMP(3),
    "runStartedAt" TIMESTAMP(3),
    "runBaseline" BOOLEAN NOT NULL DEFAULT false,
    "pageCursor" TEXT,
    "lastRunAt" TIMESTAMP(3),
    "lastRunResult" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleTasksSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleTaskLink" (
    "id" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "tasklistId" TEXT NOT NULL,
    "googleTaskId" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "taskId" TEXT,
    "googleUpdated" TEXT,
    "googleStatus" TEXT,
    "googleDeleted" BOOLEAN NOT NULL DEFAULT false,
    "lastAppliedTitle" TEXT,
    "lastAppliedDescription" TEXT,
    "candidateTitle" TEXT,
    "candidateDescription" TEXT,
    "dispatchState" TEXT,
    "dispatchBotId" TEXT,
    "dispatchGeneration" INTEGER,
    "triggerId" TEXT,
    "noteKeys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleTaskLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GoogleTasksSource_subject_tasklistId_key" ON "GoogleTasksSource"("subject", "tasklistId");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleTaskLink_taskId_key" ON "GoogleTaskLink"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleTaskLink_triggerId_key" ON "GoogleTaskLink"("triggerId");

-- CreateIndex
CREATE INDEX "GoogleTaskLink_sourceId_dispatchState_idx" ON "GoogleTaskLink"("sourceId", "dispatchState");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleTaskLink_subject_tasklistId_googleTaskId_key" ON "GoogleTaskLink"("subject", "tasklistId", "googleTaskId");

-- AddForeignKey
ALTER TABLE "GoogleTaskLink" ADD CONSTRAINT "GoogleTaskLink_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "GoogleTasksSource"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleTaskLink" ADD CONSTRAINT "GoogleTaskLink_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

