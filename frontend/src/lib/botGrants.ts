/**
 * Grant tags (TASK-1609): opt-in behaviour tags that authorize an action,
 * written only through the grant route, which records who granted them and
 * why. llm-bawt owns the vocabulary (`bot_tags/vocabulary.py` GRANT_TAGS) and
 * the rules (`bot_tags/grants.py`). Shared by the SPA and the Hono server
 * (routes/bot-grants.ts).
 */

import { BEHAVIOR_TAG } from "./botTags";

/** The grant tags BawtHub knows how to show. */
export const GRANT_TAGS: readonly string[] = [BEHAVIOR_TAG.approveOps];

export function isGrantTag(slug: string): boolean {
  return GRANT_TAGS.includes(slug);
}

/** llm-bawt's `grants.REASON_MAX`. */
export const GRANT_REASON_MAX = 1000;

/** One current grant: the tag, the bot holding it, who granted it and when. */
export interface BotGrant {
  tag: string;
  bot: string;
  grantedBy: string | null;
  grantedAt: string | null;
}

export interface BotGrantList {
  grants: BotGrant[];
  /** False when llm-bawt has no grant route yet. */
  supported: boolean;
  /** Whether the viewer is a verified person, who may grant and revoke. */
  canManage: boolean;
}

export interface GrantWriteInput {
  granted: boolean;
  reason: string;
}

/** The validated write, or the reason it is refused. */
export function validateGrantWrite(raw: unknown): GrantWriteInput | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "Expected {granted, reason}";
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((key) => key !== "granted" && key !== "reason")) return "Expected {granted, reason}";
  if (typeof body.granted !== "boolean") return "granted must be true or false";
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason) return "A reason is required";
  if (reason.length > GRANT_REASON_MAX) return `The reason is longer than ${GRANT_REASON_MAX} characters`;
  return { granted: body.granted, reason };
}

/** llm-bawt's `grants.BOT_ACTOR_PREFIX`: a bot granter is recorded as `bot:<slug>`. */
const BOT_ACTOR_PREFIX = "bot:";

export type GrantActor = { kind: "bot"; slug: string } | { kind: "person"; id: string };

/** Who granted, as recorded: a bot (a grant manager) or a signed-in person. */
export function grantActor(actor: string | null): GrantActor | null {
  if (!actor) return null;
  return actor.startsWith(BOT_ACTOR_PREFIX)
    ? { kind: "bot", slug: actor.slice(BOT_ACTOR_PREFIX.length) }
    : { kind: "person", id: actor };
}
