-- TASK-3511: animations posed by hand in the avatar viewer. Additive: a new
-- table only.

-- CreateTable
CREATE TABLE "AvatarPoseAnimation" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "duration" DOUBLE PRECISION NOT NULL,
    "loop" BOOLEAN NOT NULL DEFAULT false,
    "keys" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AvatarPoseAnimation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AvatarPoseAnimation_name_key" ON "AvatarPoseAnimation"("name");
