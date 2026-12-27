-- TASK-4242: whether a device can ring for a call from a bot (schema-additive).

-- AlterTable
ALTER TABLE "WebPushSubscription" ADD COLUMN "rings" BOOLEAN NOT NULL DEFAULT false;
