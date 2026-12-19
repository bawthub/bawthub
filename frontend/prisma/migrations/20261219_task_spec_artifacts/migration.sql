-- TASK-3558: Playground artifacts a task names as its design spec,
-- [{id, revision?, caption?}] (src/lib/taskSpecArtifacts.ts).
-- Additive: the column defaults to an empty JSON array, so existing rows start
-- with no spec and older app builds never select it.

-- AlterTable
ALTER TABLE "AgentTask" ADD COLUMN "specArtifacts" JSONB NOT NULL DEFAULT '[]';
