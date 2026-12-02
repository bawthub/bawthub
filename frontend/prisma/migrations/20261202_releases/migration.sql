-- TASK-2694: Jira-style releases. Additive only: new enum and three new
-- tables; no existing table is altered or row rewritten.
CREATE TYPE "ReleaseStatus" AS ENUM ('PLANNED', 'RELEASED');

CREATE TABLE "Release" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "ReleaseStatus" NOT NULL DEFAULT 'PLANNED',
    "targetAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Release_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ReleaseComponent" (
    "releaseId" TEXT NOT NULL,
    "component" TEXT NOT NULL,
    "version" TEXT NOT NULL,

    CONSTRAINT "ReleaseComponent_pkey" PRIMARY KEY ("releaseId","component")
);

CREATE TABLE "TaskRelease" (
    "taskId" TEXT NOT NULL,
    "releaseId" TEXT NOT NULL,
    "components" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaskRelease_pkey" PRIMARY KEY ("taskId","releaseId")
);

CREATE UNIQUE INDEX "Release_name_key" ON "Release"("name");
CREATE INDEX "Release_status_targetAt_idx" ON "Release"("status", "targetAt");
CREATE INDEX "TaskRelease_releaseId_idx" ON "TaskRelease"("releaseId");

ALTER TABLE "ReleaseComponent" ADD CONSTRAINT "ReleaseComponent_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "Release"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TaskRelease" ADD CONSTRAINT "TaskRelease_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TaskRelease" ADD CONSTRAINT "TaskRelease_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "Release"("id") ON DELETE CASCADE ON UPDATE CASCADE;
