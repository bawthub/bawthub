-- TASK-2494: per-image role and caption for task attachments. Additive only:
-- one JSONB column with a constant default; existing images stay Unsorted.
ALTER TABLE "AgentTask" ADD COLUMN     "imageLabels" JSONB NOT NULL DEFAULT '{}';
