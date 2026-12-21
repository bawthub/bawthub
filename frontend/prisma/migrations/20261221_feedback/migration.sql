-- TASK-3646: one general feedback list (schema-additive). Existing AvatarClipVote
-- rows are copied in once by a maintenance step after this release; a later
-- release drops AvatarClipVote.

-- CreateTable
CREATE TABLE "Feedback" (
    "id" TEXT NOT NULL,
    "text" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'open',
    "fixNote" TEXT,
    "fixedBy" TEXT,
    "fixedAt" TIMESTAMP(3),
    "doneAt" TIMESTAMP(3),
    "page" TEXT NOT NULL,
    "subjectKind" TEXT,
    "subjectScope" TEXT,
    "subjectId" TEXT,
    "subjectLabel" TEXT,
    "rating" TEXT,
    "imageAssetId" TEXT,
    "details" JSONB,
    "botSlug" TEXT,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Feedback_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Feedback_userId_createdAt_idx" ON "Feedback"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Feedback_status_idx" ON "Feedback"("status");

-- CreateIndex
CREATE INDEX "Feedback_page_idx" ON "Feedback"("page");

-- CreateIndex
CREATE INDEX "Feedback_subjectKind_subjectScope_subjectId_idx" ON "Feedback"("subjectKind", "subjectScope", "subjectId");
