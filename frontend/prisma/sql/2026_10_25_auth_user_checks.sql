-- TASK-1467: a placeholder email can never be verified.
--
-- Tenants get this from migration 20261025_auth_core. Prisma can't model CHECK
-- constraints, so `make db-push-ui` re-applies it here after `db push`.
-- Idempotent: safe to re-run.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'AuthUser_placeholder_unverified' AND conrelid = '"AuthUser"'::regclass
  ) THEN
    ALTER TABLE "AuthUser" ADD CONSTRAINT "AuthUser_placeholder_unverified" CHECK (NOT ("emailPlaceholder" AND "emailVerified"));
  END IF;
END $$;
