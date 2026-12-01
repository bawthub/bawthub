-- TASK-1275 S1: reserve managed workspace identities beneath TrackedRepo.
-- Additive: one enum and table, indexes, and a restricting FK to TrackedRepo.
-- The canonical checkout is virtual; no existing rows are modified.

-- CreateEnum
CREATE TYPE "ManagedWorkspaceState" AS ENUM ('UNAVAILABLE', 'READY', 'PARKED', 'RECONCILE_NEEDED', 'RETIRED');

-- CreateTable
CREATE TABLE "ManagedWorkspace" (
    "id" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "ownerBotId" TEXT NOT NULL,
    "path" TEXT,
    "branch" TEXT,
    "baseSha" TEXT,
    "headSha" TEXT,
    "activeTaskId" TEXT,
    "state" "ManagedWorkspaceState" NOT NULL DEFAULT 'UNAVAILABLE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ManagedWorkspace_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ManagedWorkspace_path_key" ON "ManagedWorkspace"("path");

-- CreateIndex
CREATE UNIQUE INDEX "ManagedWorkspace_repoId_ownerBotId_key" ON "ManagedWorkspace"("repoId", "ownerBotId");

-- CreateIndex
CREATE INDEX "ManagedWorkspace_repoId_state_idx" ON "ManagedWorkspace"("repoId", "state");

-- AddForeignKey
ALTER TABLE "ManagedWorkspace" ADD CONSTRAINT "ManagedWorkspace_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "TrackedRepo"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
