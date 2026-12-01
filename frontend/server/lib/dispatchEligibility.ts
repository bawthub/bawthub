/**
 * TASK-1329 (BOT_TAGS.md §3): bots tagged `inactive` never receive dispatched
 * task work, manual or PM cron. Fails restrictive: a bot llm-bawt doesn't list,
 * or whose tags are unreadable, counts as inactive.
 */

import { isInactiveBot } from "@/lib/botTags";
import { getBotInfo, listBots, type BotInfo } from "./botInfo";

export const INACTIVE_DISPATCH_ERROR = "Select an active bot; this one is inactive or unknown.";

/** Membership test over one roster snapshot, so a cron run decides on one read. */
export function dispatchableBots(bots: readonly BotInfo[]): (botId: string) => boolean {
  const bySlug = new Map(bots.map((bot) => [bot.slug, bot]));
  return (botId) => !isInactiveBot(bySlug.get(botId));
}

/** A fresh roster read for one cron run (bypasses the bot-info TTL cache). */
export async function loadDispatchableBots(): Promise<(botId: string) => boolean> {
  return dispatchableBots(await listBots({ fresh: true }));
}

/** Cron needs positive backend evidence, never a task-assignment fallback. */
export function cronAgentBots(bots: readonly BotInfo[]): BotInfo[] {
  const active = dispatchableBots(bots);
  return bots.filter((bot) => active(bot.slug) &&
    typeof bot.agent_backend === "string" && !!bot.agent_backend.trim() && bot.agent_backend !== "default");
}

/** Manual dispatch: may this bot be given the task right now? */
export async function canDispatchTo(botId: string): Promise<boolean> {
  return !isInactiveBot(await getBotInfo(botId, { fresh: true }));
}
