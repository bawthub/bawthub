-- TASK-3589: thumbs up/down votes on avatar animation clips (review and
-- selector training data). Additive: a new table only.

-- CreateTable
CREATE TABLE "AvatarClipVote" (
    "id" TEXT NOT NULL,
    "modelPath" TEXT NOT NULL,
    "clipId" TEXT NOT NULL,
    "clipLabel" TEXT NOT NULL,
    "slot" TEXT NOT NULL,
    "speed" DOUBLE PRECISION NOT NULL,
    "verdict" TEXT NOT NULL,
    "reasons" TEXT[],
    "note" TEXT,
    "spokenText" TEXT,
    "decisionId" TEXT,
    "botSlug" TEXT,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AvatarClipVote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AvatarClipVote_modelPath_clipId_idx" ON "AvatarClipVote"("modelPath", "clipId");

-- CreateIndex
CREATE INDEX "AvatarClipVote_createdAt_idx" ON "AvatarClipVote"("createdAt" DESC);
