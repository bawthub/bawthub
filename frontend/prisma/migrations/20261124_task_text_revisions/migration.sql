-- TASK-2604: keep the text a write replaced on a task's response or description
-- so an overwrite can be restored. Additive only: a new table; no existing
-- table is altered or row rewritten.
CREATE TABLE "AgentTaskTextRevision" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "actorType" TEXT NOT NULL,
    "actorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentTaskTextRevision_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AgentTaskTextRevision_taskId_field_createdAt_idx" ON "AgentTaskTextRevision"("taskId", "field", "createdAt");

ALTER TABLE "AgentTaskTextRevision" ADD CONSTRAINT "AgentTaskTextRevision_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
