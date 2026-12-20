-- TASK-3590: avatar motion selector. Per model and clip tuning a person sets by
-- voting (vetoed slots, speed), and the selector's decision log.
-- Additive: two new tables, nothing existing is altered.

-- CreateTable
CREATE TABLE "AvatarClipTuning" (
    "id" TEXT NOT NULL,
    "modelPath" TEXT NOT NULL,
    "clipId" TEXT NOT NULL,
    "vetoedSlots" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "speed" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AvatarClipTuning_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AvatarMotionDecision" (
    "id" BIGSERIAL NOT NULL,
    "decisionId" TEXT NOT NULL,
    "modelPath" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "kind" TEXT NOT NULL,
    "slot" TEXT NOT NULL,
    "choice" TEXT NOT NULL,
    "speed" DOUBLE PRECISION NOT NULL,
    "why" TEXT NOT NULL,
    "p" DOUBLE PRECISION NOT NULL,
    "top" JSONB NOT NULL,
    "signals" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AvatarMotionDecision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AvatarClipTuning_modelPath_clipId_key" ON "AvatarClipTuning"("modelPath", "clipId");

-- CreateIndex
CREATE UNIQUE INDEX "AvatarMotionDecision_decisionId_key" ON "AvatarMotionDecision"("decisionId");

-- CreateIndex
CREATE INDEX "AvatarMotionDecision_modelPath_at_idx" ON "AvatarMotionDecision"("modelPath", "at");

-- CreateIndex
CREATE INDEX "AvatarMotionDecision_at_idx" ON "AvatarMotionDecision"("at");
