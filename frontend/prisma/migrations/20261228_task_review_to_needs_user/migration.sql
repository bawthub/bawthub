-- TASK-4685: until now REVIEW meant the user was needed, so every card in it
-- moves to the status that says so. "updatedAt" stays: nobody edited the card.

INSERT INTO "AgentActivity" ("id", "type", "actorType", "actorId", "taskId", "projectId", "meta")
SELECT gen_random_uuid()::text, 'task.status_changed', 'system', 'review-to-needs-user', t."id", t."projectId",
       jsonb_build_object('from', 'REVIEW', 'to', 'NEEDS_USER', 'reason', 'status_split')
FROM "AgentTask" t WHERE t."status" = 'REVIEW';

UPDATE "AgentTask" SET "status" = 'NEEDS_USER' WHERE "status" = 'REVIEW';
