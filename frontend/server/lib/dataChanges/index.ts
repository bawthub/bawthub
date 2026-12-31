import { applyOnce } from "./applyOnce";
import { BUILT_IN_SLASH_COMMANDS_CHANGE, moveBuiltInSlashCommands } from "./builtInSlashCommands";
import { moveOldClipVotes } from "./oldClipVotes";
import { startingMenuKept } from "./startingMenu";

/**
 * The one-time data changes, run when the server starts. A feature that must
 * not read old data also awaits its own change first: the menus do in their
 * store, slash commands in their routes, and health checks run theirs with the check list, which starts here
 * too.
 */
export function applyDataChanges(): void {
  const changes = {
    menus: startingMenuKept(),
    "clip votes": applyOnce("old-clip-votes-to-feedback", moveOldClipVotes),
    "slash commands": applyOnce(BUILT_IN_SLASH_COMMANDS_CHANGE, moveBuiltInSlashCommands),
  };
  for (const [what, change] of Object.entries(changes)) {
    change.catch((error: unknown) => console.error(`[data] one-time change to ${what} failed:`, error));
  }
}
