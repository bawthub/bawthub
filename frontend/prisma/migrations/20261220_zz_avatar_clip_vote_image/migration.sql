-- TASK-3639: an optional screenshot attached to an avatar clip vote.
-- Also records whether a vote has stepped the clip's speed, so editing
-- it never steps twice. Additive: two columns, no rows rewritten.

-- AlterTable
ALTER TABLE "AvatarClipVote" ADD COLUMN "imageAssetId" TEXT;
ALTER TABLE "AvatarClipVote" ADD COLUMN "speedStepped" BOOLEAN NOT NULL DEFAULT false;
