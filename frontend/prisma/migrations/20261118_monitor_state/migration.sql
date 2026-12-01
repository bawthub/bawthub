-- TASK-1712: monitor state and episodes. Additive only: two new tables, no
-- change to existing tables or rows.
CREATE TABLE "MonitorState" (
    "slug" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "streak" INTEGER NOT NULL DEFAULT 0,
    "since" TIMESTAMP(3) NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL,
    "lastReason" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MonitorState_pkey" PRIMARY KEY ("slug")
);

CREATE TABLE "MonitorEpisode" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "openSlug" TEXT,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "firstError" TEXT,
    "lastError" TEXT,
    "notifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MonitorEpisode_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MonitorEpisode_openSlug_key" ON "MonitorEpisode"("openSlug");

CREATE INDEX "MonitorEpisode_slug_openedAt_idx" ON "MonitorEpisode"("slug", "openedAt");
