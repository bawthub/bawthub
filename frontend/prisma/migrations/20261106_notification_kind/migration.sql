-- TASK-2066: record which writer produced each bell entry.
CREATE TYPE "NotificationKind" AS ENUM ('bot_reply', 'push', 'approval', 'agent_task', 'alert', 'other');

ALTER TABLE "BotReplyNotification" ADD COLUMN "kind" "NotificationKind" NOT NULL DEFAULT 'bot_reply';

CREATE INDEX "BotReplyNotification_entityId_kind_createdAt_idx"
  ON "BotReplyNotification"("entityId", "kind", "createdAt" DESC);
