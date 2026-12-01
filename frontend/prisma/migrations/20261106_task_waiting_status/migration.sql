-- TASK-2115: WAITING task status + what it waits on and since when.
--
-- Additive. Prod and dev share this database, and an older Prisma client
-- throws when it reads a row whose enum value it does not know. So no row may
-- be set to WAITING until the build that knows WAITING is released everywhere
-- that reads AgentTask. The server write guard
-- (WAITING_WRITES_ENABLED in server/lib/taskStatusValidation.ts, false until
-- that release) enforces that.

-- AlterEnum
ALTER TYPE "TaskStatus" ADD VALUE 'WAITING';

-- CreateEnum
CREATE TYPE "TaskWaitingOn" AS ENUM ('RESTART', 'RELEASE', 'DECISION', 'EXTERNAL');

-- AlterTable
ALTER TABLE "AgentTask" ADD COLUMN     "waitingOn" "TaskWaitingOn",
ADD COLUMN     "waitingReason" TEXT,
ADD COLUMN     "waitingSince" TIMESTAMP(3);
