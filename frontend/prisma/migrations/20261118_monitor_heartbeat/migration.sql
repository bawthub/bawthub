-- TASK-1712: heartbeat check tokens (hash only) and last ping. Additive only:
-- one new table, removed with its HealthCheck row.
CREATE TABLE "MonitorHeartbeat" (
    "checkId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenSetAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastPingAt" TIMESTAMP(3),

    CONSTRAINT "MonitorHeartbeat_pkey" PRIMARY KEY ("checkId")
);

ALTER TABLE "MonitorHeartbeat" ADD CONSTRAINT "MonitorHeartbeat_checkId_fkey" FOREIGN KEY ("checkId") REFERENCES "HealthCheck"("id") ON DELETE CASCADE ON UPDATE CASCADE;
