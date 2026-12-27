/**
 * What a signed-in person who isn't an admin may know about bots (TASK-4325):
 * a private bot is one that doesn't exist. llm-bawt applies the same rule to
 * its own replies (service/viewer/); this is for what BawtHub stores itself.
 */
import type { Context } from "hono";
import { isPrivateBot } from "@/lib/botTags";
import { listBots, type BotInfo } from "./botInfo";
import { requestUser, requestUserIsAdmin, requestUserVia } from "./identity/requestUser";
import { verifiedServiceCaller } from "./identity/serviceCaller";

export type IsPrivate = (name: string) => boolean;

/** Admins, bots, jobs and picked profiles see every bot; a signed-in person who isn't an admin doesn't. */
export function seesEveryBot(c: Context): boolean {
  const via = requestUserVia(c);
  return !requestUser(c) || !!verifiedServiceCaller(c) || (via !== "session" && via !== "proxy") || requestUserIsAdmin(c);
}

const slugOf = (name: string) => name.trim().toLowerCase().replace(/^bot:/, "");

/** Every bot and whether it is private, read now. Throws when llm-bawt can't say. */
export async function readRoster(): Promise<{ sees: IsPrivate; isPrivate: IsPrivate }> {
  const bots = new Map((await listBots({ fresh: true, throwOnError: true })).map((bot): [string, BotInfo] => [bot.slug.toLowerCase(), bot]));
  const isPrivate: IsPrivate = (name) => {
    const bot = bots.get(slugOf(name));
    return !!bot && isPrivateBot(bot);
  };
  return { isPrivate, sees: (name) => bots.has(slugOf(name)) && !isPrivate(name) };
}

/** A name that carries a bot: bot, botId, bot_id, agentBotId, ownerBotId, linkedBotSlug, botIds… */
export const BOT_NAME = /(?:^|_)bots?(?:_ids?|_slug)?$|(?:^bot|[a-z]Bot)(?:Ids?|Slug)?$/;
/** The record belongs to this bot, so it goes with it. */
const OWNER = /^(?:bot|bot_?id|bot_?slug|owner_?bot_?id|actor_?id)$/i;
/** Someone else's record names this bot, so only the name goes. */
const MENTION = /(?:bot|actor|author|agent|sender|target|coordinator|requester|by)(?:_?entity)?(?:_?ids?|_?slug)?$/i;
/** A key that holds bots: its strings, its map keys and its records' ids name them. */
const HOLDS_BOTS = /bot|executing|stale|coordinators|lanes/i;
/** What a person or a bot said, whatever keys its JSON happens to use. */
const SAID = new Set(["arguments", "content", "input", "tool_input"]);

const HIDDEN = Symbol("hidden");

function project(value: unknown, hidden: IsPrivate, heldBy: string): unknown {
  const holdsBots = HOLDS_BOTS.test(heldBy);
  const names = (item: unknown): item is string => typeof item === "string" && item !== "" && hidden(item);
  if (Array.isArray(value)) {
    return value.filter((item) => !(holdsBots && names(item)))
      .map((item) => project(item, hidden, heldBy)).filter((item) => item !== HIDDEN);
  }
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const person = record.actorType === "user" || record.actor_type === "user";
  // A recorded change to a bot field keeps the old and new bot in `from` and `to`.
  const botChange = typeof record.field === "string" && BOT_NAME.test(record.field);
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    if (SAID.has(key)) { out[key] = item; continue; }
    if (holdsBots && item !== null && typeof item === "object" && names(key)) continue;
    const owner = OWNER.test(key) && !(person && /^actor/i.test(key));
    if ((owner || (holdsBots && (key === "id" || key === "slug"))) && names(item)) return HIDDEN;
    if ((holdsBots || botChange || (MENTION.test(key) && !person)) && names(item)) { out[key] = null; continue; }
    const shown = project(item, hidden, key);
    out[key] = shown === HIDDEN ? null : shown;
  }
  return out;
}

/** `value` without its private bots; undefined when it was one's own record. `heldBy` names what a bare map or list holds. */
export function withoutPrivateBots<T>(value: T, hidden: IsPrivate, heldBy = ""): T | undefined {
  const shown = project(value, hidden, heldBy);
  return shown === HIDDEN ? undefined : shown as T;
}

/** The same, reading the bots only when `value` names something that could be one. */
export async function forNonAdmin<T>(value: T, heldBy = ""): Promise<T | undefined> {
  let asked = false;
  withoutPrivateBots(value, () => { asked = true; return false; }, heldBy);
  return asked ? withoutPrivateBots(value, (await readRoster()).isPrivate, heldBy) : value;
}
