-- TASK-1147 one-record backfill. Run with pgq bawthub -v ON_ERROR_STOP=1 -f FILE
-- only AFTER the AgentTaskReview schema exists. Never run as a blanket response
-- migration. Snark's own 2026-10-17 conversation says his rev-4 verdict was
-- saved to TASK-1144.response. The length/checksum below fingerprint that
-- identified review's exact current bytes; if another bot edits it, this does
-- nothing and requires a new provenance check. createdAt is the import time,
-- NOT a reconstructed review-writing timestamp. The original response remains
-- untouched until the imported row is verified separately.
BEGIN;
WITH source AS (
  SELECT id, "projectId", response
  FROM "AgentTask"
  WHERE "shortId" = 'TASK-1144'
    AND length(response) = 13283
    AND md5(response) = '6695487fd3cb1c73a66e17b6b97b521a'
    AND response LIKE '## Revision 4 focused delta review%'
), imported AS (
  INSERT INTO "AgentTaskReview"
    (id, "taskId", "actorType", "actorId", stage, verdict, body,
     "targetRevision", source, "sourceNote", "idempotencyKey", "createdAt")
  SELECT 'task-1147-import-1144-snark-rev4', id, 'bot', 'snark',
    'DESIGN'::"AgentTaskReviewStage", 'APPROVE_WITH_CHANGES'::"AgentTaskReviewVerdict",
    response, 'TASK-1144 rev 4', 'IMPORTED'::"AgentTaskReviewSource",
    'Snark conversation confirms authorship; original review timestamp not independently preserved. Imported later from task.response.',
    'TASK-1144-snark-rev4-import', now()
  FROM source
  ON CONFLICT (id) DO NOTHING
  RETURNING id, "taskId", "actorType", "actorId"
), logged AS (
  INSERT INTO "AgentActivity" (id, type, "actorType", "actorId", "taskId", "projectId", meta, "createdAt")
  SELECT 'task-1147-import-1144-snark-rev4-activity', 'task.review_added',
    'system', 'al', imported."taskId", source."projectId",
    jsonb_build_object('reviewId', imported.id, 'source', 'IMPORTED', 'attributedActor', 'snark'), now()
  FROM imported JOIN source ON imported."taskId" = source.id
  RETURNING id
)
SELECT (SELECT count(*) FROM imported) AS imported_reviews,
       (SELECT count(*) FROM logged) AS logged_activities;
COMMIT;
