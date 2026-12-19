/**
 * POST /api/system/bots/:slug/deleted?before=<ISO time the delete began>
 * (TASK-3403): llm-bawt tells BawtHub a bot was deleted together with its
 * data, and BawtHub removes its own rows naming the bot from before that time
 * (lib/deletedBotRows.ts). Idempotent, so llm-bawt may retry. Answers
 * `{slug, removed}` with the counts by column. `&keep_data=1` (a profile-only
 * delete, TASK-3536) only unassigns the bot's open cards.
 *
 * Only a verified service caller (llm-bawt with the service token) may call
 * it, and only for a bot llm-bawt no longer has: a live profile is a 409 and
 * nothing is removed.
 */

import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import type { AppEnv } from "../lib/env";
import {
  createLlmServiceCall,
  defaultLlmServiceDeps,
  type LlmServiceDeps,
  type ServiceTokenFailure,
} from "../lib/auth/llmServiceClient";
import { removeDeletedBotRows } from "../lib/deletedBotRows";
import { verifiedServiceCaller } from "../lib/identity/serviceCaller";
import { noStore, refuse } from "../lib/systemRoutes";

/** llm-bawt's `is_canonical_bot_slug`: stripped, lower-case, bounded. */
const isBotSlug = (v: string) => v.length > 0 && v.length <= 128 && v === v.trim() && v === v.toLowerCase() && !v.includes("\0");

const MAX_CLOCK_SKEW_MS = 60_000;

type LookupCode = ServiceTokenFailure | "bots_unreachable" | "bots_bad_response";

class LookupFailed extends Error {
  constructor(readonly code: LookupCode, message: string = code) {
    super(message);
  }
}

export interface DeletedBotDeps {
  /** True when llm-bawt still has a profile for the slug. */
  profileExists: (slug: string) => Promise<boolean>;
  db: () => Pick<PrismaClient, "$transaction">;
}

export function llmProfileExists(deps: LlmServiceDeps = defaultLlmServiceDeps) {
  const call = createLlmServiceCall<LookupCode>(deps, "/bots", {
    unreachable: "bots_unreachable",
    badResponse: "bots_bad_response",
    upstream503: new Set<LookupCode>(["service_token_unconfigured"]),
  }, (code, message) => new LookupFailed(code, message));
  return async (slug: string): Promise<boolean> => {
    const reply = await call("GET", `/${encodeURIComponent(slug)}/profile`);
    if (reply.status === 404) return false;
    if (reply.status === 200) return true;
    throw new LookupFailed("bots_bad_response", `profile lookup answered HTTP ${reply.status}`);
  };
}

export function createDeletedBotRoutes(deps: DeletedBotDeps) {
  const routes = new Hono<AppEnv>();
  routes.post("/api/system/bots/:slug/deleted", async (c) => {
    if (!verifiedServiceCaller(c)) {
      return refuse(c, 403, "service_caller_required", "Only llm-bawt, with the service token, reports a deleted bot");
    }
    const slug = c.req.param("slug");
    if (!isBotSlug(slug)) return refuse(c, 422, "invalid_slug", "Not a bot slug");
    // When the delete began: only older rows are the deleted bot's (a bot
    // recreated under the slug afterwards keeps its own).
    const before = new Date(c.req.query("before") ?? "");
    if (Number.isNaN(before.valueOf()) || before.valueOf() > Date.now() + MAX_CLOCK_SKEW_MS) {
      return refuse(c, 422, "invalid_before", "`before` must be the time the delete began (ISO 8601)");
    }
    try {
      if (await deps.profileExists(slug)) {
        return refuse(c, 409, "bot_exists", `${slug} still exists; nothing was removed`);
      }
    } catch (err) {
      if (!(err instanceof LookupFailed)) throw err;
      console.error(`[deleted-bot] ${slug}: ${err.code}: ${err.message}`);
      return refuse(c, 503, err.code, "Could not confirm the bot is deleted; nothing was removed");
    }
    const openCardsOnly = c.req.query("keep_data") === "1";
    const removed = await removeDeletedBotRows(deps.db(), slug, before, { openCardsOnly });
    if (Object.keys(removed).length) console.log(`[deleted-bot] ${slug}: removed ${JSON.stringify(removed)}`);
    noStore(c);
    return c.json({ slug, removed });
  });
  return routes;
}
