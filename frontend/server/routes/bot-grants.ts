/**
 * Grant tags (TASK-1609).
 *
 * GET /api/system/bot-grants                  — every current grant, with who granted it and when;
 *                                              any request user. An llm-bawt without the route (404)
 *                                              has no grants.
 * PUT /api/system/bot-grants/:tag/bots/:bot   — grant or revoke: {granted, reason}
 *
 * Granting and revoking need a verified person (a signed-in session or a
 * trusted identity proxy); a picked user, a bot or a cron job gets 403. The
 * actor llm-bawt records is that verified user id; the client never names one.
 * llm-bawt is called with the service token (lib/auth/botGrants.ts) and
 * decides whether the write is allowed: its 403/409 refusals come back with
 * their code. Bots grant through the `bots_grant_set` MCP tool, not here.
 *
 * `/api/system` is in both Traefik frontend-api label lists.
 */

import { Hono, type Context } from "hono";
import type { AppEnv } from "../lib/env";
import { botGrants, GrantsUnavailable, type BotGrantsClient } from "../lib/auth/botGrants";
import type { LlmServiceReply } from "../lib/auth/llmServiceClient";
import { requestUser, userRequired } from "../lib/identity/requestUser";
import { isRecord, noStore, readJsonBody, refuse, verifiedPerson } from "../lib/systemRoutes";
import { validateGrantWrite, type BotGrant } from "@/lib/botGrants";

export interface BotGrantsDeps {
  grants: Pick<BotGrantsClient, "list" | "set">;
}

/** llm-bawt's `TAG_SLUG` and `is_canonical_bot_slug`: anything else can't name a grant. */
const TAG_SLUG_RE = /^[a-z][a-z0-9_]{0,63}$/;
const isBotSlug = (v: string) => v.length > 0 && v.length <= 128 && v === v.trim() && v === v.toLowerCase() && !v.includes("\0");

class BadUpstream extends Error {}

const isTimeOrNull = (v: unknown) => v === null || (typeof v === "string" && Number.isFinite(Date.parse(v)));

/** One llm-bawt grant in BawtHub's shape, or null when it isn't one. */
function toGrant(raw: unknown): (BotGrant & { granted: boolean }) | null {
  if (!isRecord(raw) || typeof raw.tag !== "string" || typeof raw.bot !== "string"
    || typeof raw.granted !== "boolean" || (raw.granted_by !== null && typeof raw.granted_by !== "string")
    || !isTimeOrNull(raw.granted_at)) return null;
  return {
    tag: raw.tag, bot: raw.bot, granted: raw.granted,
    grantedBy: raw.granted_by as string | null, grantedAt: raw.granted_at as string | null,
  };
}

/** Maps a failure to reach a usable llm-bawt answer to 503. */
async function guarded(c: Context<AppEnv>, route: string, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof GrantsUnavailable) {
      console.error(`[bot-grants] ${route}: ${err.code}: ${err.message}`);
      return refuse(c, 503, err.code, "The grant service is unavailable");
    }
    if (err instanceof BadUpstream) {
      console.error(`[bot-grants] ${route}: ${err.message}`);
      return refuse(c, 503, "grants_bad_response", "The grant service gave an unexpected answer");
    }
    throw err;
  }
}

/** llm-bawt's 4xx answers to a write, in BawtHub's shape. */
function upstreamRefusal(c: Context<AppEnv>, reply: LlmServiceReply): Response {
  const detail = isRecord(reply.body) ? reply.body.detail : undefined;
  if ((reply.status === 403 || reply.status === 409) && isRecord(detail)
    && typeof detail.code === "string" && typeof detail.message === "string") {
    return refuse(c, reply.status, detail.code, detail.message);
  }
  if (reply.status === 404) return refuse(c, 404, "not_found", typeof detail === "string" ? detail : "No such bot or grant tag");
  if (reply.status === 422 || reply.status === 400) {
    return refuse(c, 400, "invalid_request", typeof detail === "string" ? detail : "llm-bawt refused the request");
  }
  throw new BadUpstream(`unexpected HTTP ${reply.status}`);
}

export function createBotGrantsRoutes(deps: BotGrantsDeps = { grants: botGrants }) {
  const routes = new Hono<AppEnv>();

  routes.get("/api/system/bot-grants", async (c) => {
    if (!requestUser(c)) return userRequired(c);
    const canManage = verifiedPerson(c) !== null;
    return guarded(c, "list", async () => {
      const reply = await deps.grants.list();
      if (reply.status === 404) {
        // An older llm-bawt has no grant route, so nobody holds one.
        noStore(c);
        return c.json({ grants: [], supported: false, canManage });
      }
      const body = reply.body;
      if (reply.status !== 200 || !isRecord(body) || !Array.isArray(body.data)) {
        throw new BadUpstream(`list HTTP ${reply.status}`);
      }
      const rows = body.data.map(toGrant);
      if (rows.some((row) => row === null)) throw new BadUpstream("malformed grant in list");
      const grants: BotGrant[] = rows.flatMap((row) => (row && row.granted
        ? [{ tag: row.tag, bot: row.bot, grantedBy: row.grantedBy, grantedAt: row.grantedAt }] : []));
      noStore(c);
      return c.json({ grants, supported: true, canManage });
    });
  });

  routes.put("/api/system/bot-grants/:tag/bots/:bot", async (c) => {
    const actor = verifiedPerson(c);
    if (!actor) return refuse(c, 403, "sign_in_required", "Sign in to grant or revoke");
    const tag = c.req.param("tag");
    const bot = c.req.param("bot");
    if (!TAG_SLUG_RE.test(tag) || !isBotSlug(bot)) return refuse(c, 404, "not_found", "No such bot or grant tag");
    const input = validateGrantWrite(await readJsonBody(c));
    if (typeof input === "string") return refuse(c, 400, "invalid_request", input);
    return guarded(c, "set", async () => {
      const reply = await deps.grants.set(tag, bot, { ...input, actor });
      if (reply.status !== 200) return upstreamRefusal(c, reply);
      const grant = toGrant(reply.body);
      if (!grant) throw new BadUpstream("grant missing from llm-bawt's answer");
      const changed = isRecord(reply.body) && reply.body.changed === true;
      if (changed) console.info(`[bot-grants] ${actor} ${grant.granted ? "granted" : "revoked"} ${grant.tag} on ${grant.bot}`);
      noStore(c);
      return c.json({ grant, changed });
    });
  });

  return routes;
}

export const botGrantsRoutes = createBotGrantsRoutes();
