-- TASK-4253: when a release's code was picked (schema-additive).

-- AlterTable
ALTER TABLE "Release" ADD COLUMN "pickedAt" TIMESTAMP(3);
