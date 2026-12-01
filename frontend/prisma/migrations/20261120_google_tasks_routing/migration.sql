-- TASK-905: route newly imported Google tasks with one utility-model call, and
-- import Google subtasks as steps of their parent's card. Additive only: nullable columns on GoogleTaskLink; existing links are untouched.
ALTER TABLE "GoogleTaskLink" ADD COLUMN "routeState" TEXT,
ADD COLUMN "routeRequestedAt" TIMESTAMP(3),
ADD COLUMN "rawTitle" TEXT,
ADD COLUMN "routeReason" TEXT,
ADD COLUMN "parentGoogleTaskId" TEXT,
ADD COLUMN "stepId" TEXT;
