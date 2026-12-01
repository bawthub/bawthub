-- TASK-892: restart-safe recurring initiative ownership and checkpoints.
--
-- BawtHub owns initiative state because AgentTask is the durable work anchor.
-- The state row is a full latest snapshot guarded by an expiring lease and a
-- monotonic generation. Events are append-only intent/outcome evidence used to
-- reconcile ambiguous side effects after interruption. This is deliberately not
-- a scheduler or execution queue.

CREATE TABLE IF NOT EXISTS "AgentInitiativeState" (
  "taskId"                TEXT NOT NULL,
  "mandateVersion"        TEXT NOT NULL,
  "objective"             TEXT NOT NULL,
  "acceptanceCriteria"    TEXT NOT NULL,
  "currentTaskRef"        TEXT NOT NULL,
  "nextAction"            TEXT NOT NULL,
  "completedEvidence"     JSONB NOT NULL DEFAULT '[]'::jsonb,
  "blockers"              JSONB NOT NULL DEFAULT '[]'::jsonb,
  "operationIds"          JSONB NOT NULL DEFAULT '[]'::jsonb,
  "pendingCallbacks"      JSONB NOT NULL DEFAULT '[]'::jsonb,
  "unresolvedUncertainty" TEXT,
  "generation"            INTEGER NOT NULL DEFAULT 0,
  "leaseOwner"            TEXT,
  "leaseTokenHash"        TEXT,
  "leaseExpiresAt"        TIMESTAMP(3),
  "runId"                 TEXT,
  "runSessionId"          TEXT,
  "runTurnId"             TEXT,
  "runTriggerMessageId"   TEXT,
  "createdAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"             TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentInitiativeState_pkey" PRIMARY KEY ("taskId")
);

CREATE TABLE IF NOT EXISTS "AgentInitiativeEvent" (
  "id"               TEXT NOT NULL,
  "taskId"           TEXT NOT NULL,
  "runId"            TEXT NOT NULL,
  "generation"       INTEGER NOT NULL,
  "kind"             TEXT NOT NULL,
  "operationKey"     TEXT,
  "operationId"      TEXT,
  "outcome"          TEXT,
  "detail"           JSONB,
  "sessionId"        TEXT,
  "turnId"           TEXT,
  "triggerMessageId" TEXT,
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentInitiativeEvent_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  ALTER TABLE "AgentInitiativeState"
    ADD CONSTRAINT "AgentInitiativeState_taskId_fkey"
    FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

DO $$
BEGIN
  ALTER TABLE "AgentInitiativeEvent"
    ADD CONSTRAINT "AgentInitiativeEvent_taskId_fkey"
    FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

CREATE INDEX IF NOT EXISTS "AgentInitiativeState_leaseExpiresAt_idx"
  ON "AgentInitiativeState" ("leaseExpiresAt");
CREATE INDEX IF NOT EXISTS "AgentInitiativeState_runId_idx"
  ON "AgentInitiativeState" ("runId");
CREATE UNIQUE INDEX IF NOT EXISTS "AgentInitiativeEvent_taskId_runId_kind_operationKey_key"
  ON "AgentInitiativeEvent" ("taskId", "runId", "kind", "operationKey");
CREATE INDEX IF NOT EXISTS "AgentInitiativeEvent_taskId_createdAt_idx"
  ON "AgentInitiativeEvent" ("taskId", "createdAt");
CREATE INDEX IF NOT EXISTS "AgentInitiativeEvent_operationId_idx"
  ON "AgentInitiativeEvent" ("operationId");
