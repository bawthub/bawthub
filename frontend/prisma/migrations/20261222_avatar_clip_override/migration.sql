-- TASK-3655: a person's hand-edited version of an avatar clip. Additive: a new
-- table only.

-- CreateTable
CREATE TABLE "AvatarClipOverride" (
    "id" TEXT NOT NULL,
    "modelPath" TEXT NOT NULL,
    "clipId" TEXT NOT NULL,
    "animation" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AvatarClipOverride_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AvatarClipOverride_modelPath_clipId_key" ON "AvatarClipOverride"("modelPath", "clipId");
