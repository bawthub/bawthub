/**
 * POST /api/system/bots/:slug/renamed with `{"slug": "<new ID>"}` (TASK-4564):
 * llm-bawt is giving the bot `:slug` a new ID, and BawtHub's rows follow it
 * (lib/renamedBotRows.ts). It asks just before its own change is final, so a
 * failure here stops the rename; once more after, for rows written meanwhile;
 * and the other way round to undo a rename that failed. Repeating is harmless.
 * Answers `{slug, moved}` with the counts by column.
 *
 * Only a verified service caller may call it, and only for one bot: llm-bawt's
 * list must show exactly one of the two IDs, or rows of two bots would mix.
 */
import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import type { listBots } from "../lib/botInfo";
import type { AppEnv } from "../lib/env";
import { moveRenamedBotRows } from "../lib/renamedBotRows";
import { noStore, refuse } from "../lib/systemRoutes";
import { isBotSlug } from "./deleted-bot";

export interface RenamedBotDeps {
  bots: typeof listBots;
  db: () => Pick<PrismaClient, "$transaction">;
}

export function createRenamedBotRoutes(deps: RenamedBotDeps) {
  const routes = new Hono<AppEnv>();
  routes.post("/api/system/bots/:slug/renamed", async (c) => {
    const from = c.req.param("slug");
    const body = await c.req.json().catch(() => null) as { slug?: unknown } | null;
    const to = body?.slug;
    if (!isBotSlug(from) || typeof to !== "string" || !isBotSlug(to) || to === from) {
      return refuse(c, 422, "invalid_slug", "Expected the bot's old ID in the path and its new one in `slug`");
    }
    let ids: Set<string>;
    try {
      // Read fresh, which also gives this server's own bot lookups the new ID.
      ids = new Set((await deps.bots({ fresh: true, throwOnError: true })).map((bot) => bot.slug));
    } catch {
      return refuse(c, 503, "bots_unreachable", "Could not read the bot list; nothing was moved");
    }
    if (ids.has(from) === ids.has(to)) {
      return refuse(c, 409, "not_one_bot", `${from} and ${to} are not one bot's IDs; nothing was moved`);
    }
    const moved = await moveRenamedBotRows(deps.db(), from, to);
    if (Object.keys(moved).length) console.log(`[renamed-bot] ${from} -> ${to}: moved ${JSON.stringify(moved)}`);
    noStore(c);
    return c.json({ slug: to, moved });
  });
  return routes;
}
