-- TASK-2812: web push subscriptions, one per device. Additive only: one new
-- table; no existing table is altered or row rewritten.
CREATE TABLE "WebPushSubscription" (
    "id" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSentAt" TIMESTAMP(3),

    CONSTRAINT "WebPushSubscription_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WebPushSubscription_endpoint_key" ON "WebPushSubscription"("endpoint");

CREATE INDEX "WebPushSubscription_entityId_idx" ON "WebPushSubscription"("entityId");
