-- TASK-4894: when phones were told an outage began, and that it ended.

-- AlterTable
ALTER TABLE "MonitorEpisode" ADD COLUMN     "pushedAt" TIMESTAMP(3),
ADD COLUMN     "recoveryPushedAt" TIMESTAMP(3);
