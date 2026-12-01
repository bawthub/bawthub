-- TASK-2066 one-time backfill, run once after the 20261106_notification_kind
-- schema is applied (db push or migrate deploy). Idempotent. Kept out of the
-- migration so it stays schema-additive and copy-safe for tenant migrate-db.
-- Backfill from the type each writer already stored in metadata. The chat
-- reply hook stores none (the default covers it); untyped POST
-- /api/notifications rows have a generated `notif-` turn id.
UPDATE "BotReplyNotification"
SET "kind" = (metadata->>'type')::"NotificationKind"
WHERE metadata->>'type' IN ('push', 'approval', 'agent_task');

UPDATE "BotReplyNotification"
SET "kind" = 'other'
WHERE metadata->>'type' IS DISTINCT FROM 'push'
  AND metadata->>'type' IS DISTINCT FROM 'approval'
  AND metadata->>'type' IS DISTINCT FROM 'agent_task'
  AND "turnId" LIKE 'notif-%';
