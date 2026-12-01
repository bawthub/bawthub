-- Create AvatarAnimation table (TASK-213)
-- Matches the Prisma model added to schema.prisma. Created via raw SQL
-- to avoid touching pre-existing drift on AgentProject.nextSteps and
-- AvatarSettings.cameraPresetId (unrelated to this task).

CREATE TABLE IF NOT EXISTS "AvatarAnimation" (
    "id"          SERIAL PRIMARY KEY,
    "name"        TEXT NOT NULL,
    "description" TEXT,
    "enabled"     BOOLEAN NOT NULL DEFAULT true,
    "sortOrder"   INTEGER NOT NULL DEFAULT 0,
    "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"   TIMESTAMP(3) NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "AvatarAnimation_name_key"
    ON "AvatarAnimation"("name");

CREATE INDEX IF NOT EXISTS "AvatarAnimation_enabled_sortOrder_idx"
    ON "AvatarAnimation"("enabled", "sortOrder");
