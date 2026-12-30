-- TASK-4736: Apple's address for calls to the iPhone app (schema-additive).

-- AlterTable
ALTER TABLE "WebPushSubscription" ADD COLUMN "ringEndpoint" TEXT;
