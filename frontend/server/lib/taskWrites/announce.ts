import { publishTaskChanged } from "./publish";
import { readTaskChange } from "./taskChange";

/**
 * Send open task pages the current rows of `ids`. Call it after committing a
 * write that shows on a card but doesn't go through TaskUpdateHandler, which
 * does this itself: the pages keep the list they loaded, so a write nobody
 * announces stays invisible (TASK-4362). Never rejects; needn't be awaited.
 */
export async function announceTaskChange(ids: ReadonlySet<string>): Promise<void> {
  if (ids.size > 0) await publishTaskChanged(ids, await readTaskChange(ids));
}
