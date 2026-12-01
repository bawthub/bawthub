-- Deferral does not settle a Blocker: its resolution remains OPEN.
ALTER TABLE "AgentTaskReviewFinding" ADD COLUMN "deferral" JSONB;
