-- TASK-1712: bot-wake bookkeeping on monitor episodes. Additive only:
-- nullable columns (one JSONB) and one counter with a default.
ALTER TABLE "MonitorEpisode" ADD COLUMN     "notifyCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "recoveryNotifiedAt" TIMESTAMP(3),
ADD COLUMN     "wakeAttemptAt" TIMESTAMP(3),
ADD COLUMN     "wakeBotId" TEXT,
ADD COLUMN     "wakeDeliveryId" TEXT,
ADD COLUMN     "wakeError" TEXT,
ADD COLUMN     "wakePending" JSONB;
