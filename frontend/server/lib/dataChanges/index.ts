import { applyOnce } from "./applyOnce";
import { moveOldClipVotes } from "./oldClipVotes";
import { savedMenusConverted } from "./savedMenus";

/**
 * The one-time data changes, run when the server starts. A feature that must
 * not read old data also awaits its own change first: the menus do in their
 * store, and health checks run theirs with the check list, which starts here
 * too.
 */
export function applyDataChanges(): void {
  const changes = { menus: savedMenusConverted(), "clip votes": applyOnce("old-clip-votes-to-feedback", moveOldClipVotes) };
  for (const [what, change] of Object.entries(changes)) {
    change.catch((error: unknown) => console.error(`[data] one-time change to ${what} failed:`, error));
  }
}
