-- TASK-4896: built-in slash commands this install removed or replaced.

-- CreateTable
CREATE TABLE "RemovedSlashCommand" (
    "actionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RemovedSlashCommand_pkey" PRIMARY KEY ("actionId")
);
