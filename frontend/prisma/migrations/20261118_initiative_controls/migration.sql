-- TASK-894: initiative hold, defer and no-progress controls. Additive only.
ALTER TABLE "AgentInitiativeState" ADD COLUMN     "consecutiveDefers" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "deferReason" TEXT,
ADD COLUMN     "deferRef" TEXT,
ADD COLUMN     "deferUntil" TIMESTAMP(3),
ADD COLUMN     "heldAt" TIMESTAMP(3),
ADD COLUMN     "heldBy" TEXT,
ADD COLUMN     "holdReason" TEXT,
ADD COLUMN     "runStartEvidenceCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "runStartedAt" TIMESTAMP(3),
ADD COLUMN     "runsWithoutEvidence" INTEGER NOT NULL DEFAULT 0;
