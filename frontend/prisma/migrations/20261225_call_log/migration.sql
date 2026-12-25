-- TASK-4083: a call's audio reports, kept 14 days (schema-additive).

-- CreateTable
CREATE TABLE "CallLogEntry" (
    "id" BIGSERIAL NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "at" TIMESTAMP(3) NOT NULL,
    "userId" TEXT NOT NULL,
    "tag" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "ua" TEXT,

    CONSTRAINT "CallLogEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CallLogEntry_receivedAt_idx" ON "CallLogEntry"("receivedAt");
