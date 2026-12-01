-- TASK-1694: app actions bindable to keyboard shortcuts and slash commands.
-- A NavShortcut with action RUN_ACTION and a SlashCommand with an actionId run
-- a first-party app action (src/lib/appActions.ts) instead of navigating or
-- inserting a prompt template.
--
-- Additive: one nullable column on each table. No statement reads or rewrites
-- existing rows. Older app builds never name these columns; they skip
-- non-NAVIGATE shortcuts and treat an action slash command as a plain prompt.

-- AlterTable
ALTER TABLE "NavShortcut" ADD COLUMN     "actionId" TEXT;

-- AlterTable
ALTER TABLE "SlashCommand" ADD COLUMN     "actionId" TEXT;
