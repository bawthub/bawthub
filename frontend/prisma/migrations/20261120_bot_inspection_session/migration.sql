-- TASK-2523: separate server-only inspection sessions. No Better Auth cookie,
-- token, or change to existing sessions. One generation per owner and bot.
CREATE TABLE "BotInspectionSession" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "BotInspectionSession_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BotInspectionSession_ownerId_botId_key" ON "BotInspectionSession"("ownerId", "botId");

ALTER TABLE "BotInspectionSession" ADD CONSTRAINT "BotInspectionSession_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "AuthUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;
