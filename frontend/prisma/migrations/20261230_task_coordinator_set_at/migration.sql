-- TASK-4811: when a card's coordinator was given it. Cards go to the coordinator
-- with the fewest open ones; equals take turns by this.

-- AlterTable
ALTER TABLE "AgentTask" ADD COLUMN     "coordinatorSetAt" TIMESTAMP(3);
