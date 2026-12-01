-- Add DELETED value to TaskStatus enum
-- Backs the soft-delete migration: api/agents/tasks/[id] DELETE handler now
-- sets status=DELETED instead of hard-deleting the row. Keeping the row
-- preserves the link from AgentActivity.taskId so prior lifecycle events
-- (ASSIGNED, DISPATCHED, etc.) don't get orphaned by onDelete:SetNull.

ALTER TYPE "TaskStatus" ADD VALUE IF NOT EXISTS 'DELETED';
