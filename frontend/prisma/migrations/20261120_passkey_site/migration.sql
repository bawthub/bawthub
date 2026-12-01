-- TASK-2544: where each passkey was made. Additive only: two nullable text
-- columns, no default and no index; existing passkeys stay NULL (not recorded).
ALTER TABLE "AuthPasskey" ADD COLUMN     "rpId" TEXT,
ADD COLUMN     "origin" TEXT;
