-- TASK-4931: free-form labels on a task, in their stored spelling (src/lib/taskLabels.ts).

-- AlterTable
ALTER TABLE "AgentTask" ADD COLUMN     "labels" TEXT[] DEFAULT ARRAY[]::TEXT[];
