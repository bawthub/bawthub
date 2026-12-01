-- TASK-907: durable Keep source and text-hash receipts. Apply only this SQL;
-- prisma db push against the current live DB proposes unrelated destructive drops.
CREATE TABLE IF NOT EXISTS "KeepImportSource" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "account" TEXT NOT NULL,
    "noteName" TEXT NOT NULL,
    "noteTitle" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "KeepImportSource_account_key" ON "KeepImportSource"("account");

CREATE TABLE IF NOT EXISTS "KeepTaskImport" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sourceId" TEXT NOT NULL,
    "textHash" TEXT NOT NULL,
    "content" TEXT,
    "taskId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "KeepTaskImport_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "KeepImportSource"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "KeepTaskImport_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "KeepTaskImport_taskId_key" ON "KeepTaskImport"("taskId");
CREATE INDEX IF NOT EXISTS "KeepTaskImport_taskId_idx" ON "KeepTaskImport"("taskId");
CREATE UNIQUE INDEX IF NOT EXISTS "KeepTaskImport_sourceId_textHash_key" ON "KeepTaskImport"("sourceId", "textHash");
