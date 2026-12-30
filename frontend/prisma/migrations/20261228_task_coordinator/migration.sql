-- TASK-4685: the coordinator that checks a card's finished work, and NEEDS_USER,
-- the only status that means the user is needed (REVIEW now goes to a coordinator).
--
-- The rows move in the next migration: Postgres can't use a new enum value in
-- the transaction that adds it.

-- AlterEnum
ALTER TYPE "TaskStatus" ADD VALUE 'NEEDS_USER';

-- AlterTable
ALTER TABLE "AgentTask" ADD COLUMN     "coordinatorBotId" TEXT;
