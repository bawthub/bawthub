/**
 * TASK-1329 (BOT_TAGS.md §3): bots tagged `inactive` never receive dispatched
 * task work. Fails restrictive: a bot llm-bawt doesn't list,
 * or whose tags are unreadable, counts as inactive.
 */

import { isInactiveBot } from "@/lib/botTags";
import { getBotInfo } from "./botInfo";

export const INACTIVE_DISPATCH_ERROR = "Select an active bot; this one is inactive or unknown.";

/** May this bot be given the task right now? */
export async function canDispatchTo(botId: string): Promise<boolean> {
  return !isInactiveBot(await getBotInfo(botId, { fresh: true }));
}
