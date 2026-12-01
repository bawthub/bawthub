-- TASK-700: durable BawtHub task ↔ llm-bawt session/turn associations.
--
-- This file is intentionally idempotent and complete: applying it creates the
-- Prisma-declared enum/tables/indexes plus the PostgreSQL-only partial unique
-- index that Prisma schema syntax cannot represent. No cross-database foreign
-- keys are possible or desired; session/turn/message identifiers are logical
-- references to llm-bawt-owned data.

DO $$
BEGIN
  CREATE TYPE "TaskAssociationSource" AS ENUM (
    'DISPATCH',
    'CHAT',
    'AGENT',
    'MANUAL',
    'RECON'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

CREATE TABLE IF NOT EXISTS "AgentConversationIdentity" (
  "sessionId"     TEXT NOT NULL,
  "botId"         TEXT NOT NULL,
  "userId"        TEXT NOT NULL,
  "firstLinkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentConversationIdentity_pkey" PRIMARY KEY ("sessionId")
);

CREATE TABLE IF NOT EXISTS "AgentTaskSession" (
  "id"          TEXT NOT NULL,
  "taskId"      TEXT NOT NULL,
  "sessionId"   TEXT NOT NULL,
  "botId"       TEXT NOT NULL,
  "userId"      TEXT NOT NULL,
  "isPrimary"   BOOLEAN NOT NULL DEFAULT false,
  "source"      "TaskAssociationSource" NOT NULL,
  "linkedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastUsedAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentTaskSession_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AgentTaskTurn" (
  "id"                TEXT NOT NULL,
  "taskSessionId"     TEXT NOT NULL,
  "triggerMessageId"  TEXT NOT NULL,
  "turnId"            TEXT,
  "source"            "TaskAssociationSource" NOT NULL,
  "linkedAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentTaskTurn_pkey" PRIMARY KEY ("id")
);

-- Upgrade preflight. V1 accepted uppercase UUIDs, so every uniqueness and
-- ownership check uses lower(sessionId/triggerMessageId) before normalization.
-- Abort loudly rather than choosing a row or allowing an UPDATE to collide.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "AgentTaskSession"
    GROUP BY lower("sessionId")
    HAVING count(DISTINCT ("botId", "userId")) > 1
  ) THEN
    RAISE EXCEPTION 'Conflicting AgentTaskSession owners for normalized sessionId';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "AgentTaskSession"
    GROUP BY "taskId", lower("sessionId")
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'AgentTaskSession collision after sessionId normalization';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "AgentTaskTurn"
    GROUP BY "taskSessionId", lower("triggerMessageId")
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'AgentTaskTurn collision after triggerMessageId normalization';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "AgentConversationIdentity"
    GROUP BY lower("sessionId")
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'AgentConversationIdentity collision after sessionId normalization';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "AgentConversationIdentity"
    GROUP BY lower("sessionId")
    HAVING count(DISTINCT ("botId", "userId")) > 1
  ) THEN
    RAISE EXCEPTION 'Conflicting AgentConversationIdentity owners for normalized sessionId';
  END IF;

  -- Compare existing registry rows against every task-session row BEFORE the
  -- insert/FK. ON CONFLICT must never preserve a contradictory owner silently.
  IF EXISTS (
    SELECT 1
    FROM "AgentConversationIdentity" identity
    JOIN "AgentTaskSession" session
      ON lower(identity."sessionId") = lower(session."sessionId")
    WHERE identity."botId" <> session."botId"
       OR identity."userId" <> session."userId"
  ) THEN
    RAISE EXCEPTION 'AgentConversationIdentity owner conflicts with AgentTaskSession';
  END IF;
END
$$;

-- Normalize registry parents first. An already-applied v3 FK uses ON UPDATE
-- CASCADE, so this safely carries sessionId changes into AgentTaskSession. The
-- collision preflights above make both the parent PK and child unique index safe.
UPDATE "AgentConversationIdentity"
SET "sessionId" = lower("sessionId")
WHERE "sessionId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND "sessionId" <> lower("sessionId");

-- On v1/v2 or partially applied installs there may be no identity FK yet, so
-- normalize remaining task-session rows directly after parent normalization.
UPDATE "AgentTaskSession"
SET "sessionId" = lower("sessionId")
WHERE "sessionId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND "sessionId" <> lower("sessionId");

UPDATE "AgentTaskTurn"
SET "triggerMessageId" = lower("triggerMessageId")
WHERE "triggerMessageId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND "triggerMessageId" <> lower("triggerMessageId");

UPDATE "AgentTaskTurn"
SET "turnId" = lower("turnId")
WHERE "turnId" ~* '^turn-[0-9a-f]{32}$'
  AND "turnId" <> lower("turnId");

-- Re-check exact normalized ownership before idempotent backfill. This covers
-- partially applied states where identity rows predate task-session rows.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "AgentConversationIdentity" identity
    JOIN "AgentTaskSession" session
      ON identity."sessionId" = session."sessionId"
    WHERE identity."botId" <> session."botId"
       OR identity."userId" <> session."userId"
  ) THEN
    RAISE EXCEPTION 'Normalized AgentConversationIdentity owner mismatch';
  END IF;
END
$$;

INSERT INTO "AgentConversationIdentity" ("sessionId", "botId", "userId", "firstLinkedAt")
SELECT "sessionId", min("botId"), min("userId"), min("linkedAt")
FROM "AgentTaskSession"
GROUP BY "sessionId"
ON CONFLICT ("sessionId") DO NOTHING;

-- Defensive post-insert assertion: replay can never retain a mismatched owner.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "AgentConversationIdentity" identity
    JOIN "AgentTaskSession" session
      ON identity."sessionId" = session."sessionId"
    WHERE identity."botId" <> session."botId"
       OR identity."userId" <> session."userId"
  ) THEN
    RAISE EXCEPTION 'Backfilled AgentConversationIdentity owner mismatch';
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS "AgentConversationIdentity_botId_userId_idx"
  ON "AgentConversationIdentity" ("botId", "userId");

DO $$
BEGIN
  ALTER TABLE "AgentTaskSession"
    ADD CONSTRAINT "AgentTaskSession_taskId_fkey"
    FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

DO $$
BEGIN
  ALTER TABLE "AgentTaskSession"
    ADD CONSTRAINT "AgentTaskSession_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "AgentConversationIdentity"("sessionId")
    ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

DO $$
BEGIN
  ALTER TABLE "AgentTaskTurn"
    ADD CONSTRAINT "AgentTaskTurn_taskSessionId_fkey"
    FOREIGN KEY ("taskSessionId") REFERENCES "AgentTaskSession"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS "AgentTaskSession_taskId_sessionId_key"
  ON "AgentTaskSession" ("taskId", "sessionId");

CREATE INDEX IF NOT EXISTS "AgentTaskSession_taskId_lastUsedAt_idx"
  ON "AgentTaskSession" ("taskId", "lastUsedAt");

CREATE INDEX IF NOT EXISTS "AgentTaskSession_sessionId_idx"
  ON "AgentTaskSession" ("sessionId");

-- Final invariant for all writers: never more than one primary conversation
-- for a task. Store/service transactions also lock the parent task row so the
-- first linked session is selected deterministically under concurrent inserts.
CREATE UNIQUE INDEX IF NOT EXISTS "AgentTaskSession_one_primary_per_task"
  ON "AgentTaskSession" ("taskId")
  WHERE "isPrimary" = true;

CREATE UNIQUE INDEX IF NOT EXISTS "AgentTaskTurn_taskSessionId_triggerMessageId_key"
  ON "AgentTaskTurn" ("taskSessionId", "triggerMessageId");

CREATE INDEX IF NOT EXISTS "AgentTaskTurn_triggerMessageId_idx"
  ON "AgentTaskTurn" ("triggerMessageId");

CREATE INDEX IF NOT EXISTS "AgentTaskTurn_turnId_idx"
  ON "AgentTaskTurn" ("turnId");
