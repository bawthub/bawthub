/**
 * Server-side bot info lookup — ported from src/app/api/chat/_lib/botInfo.ts.
 * Small in-memory TTL cache for bot config from llm-bawt.
 */

import { llmFetch } from "./llmFetch";

export interface BotInfo {
  slug: string;
  name?: string;
  default_model?: string | null;
  agent_backend?: string | null;
  /** TASK-1329 tags; null when llm-bawt could not read them (checks fail restrictive). */
  tags: string[] | null;
  include_in_global_search?: boolean | null;
  /** The avatar as a data: URL; absent when it has none or it couldn't be drawn. */
  avatar_render?: string;
}

const TTL_MS = 60_000;

let cache: { fetchedAt: number; bots: Map<string, BotInfo> } | null = null;
let pending: Promise<Map<string, BotInfo>> | null = null;

async function fetchBotMap(): Promise<Map<string, BotInfo>> {
  const res = await llmFetch(null, `/v1/bots`, {
    timeoutMs: 5000,
  });
  // A failed or unparseable read throws rather than yielding an empty map, so it
  // never replaces a good cached roster and never reads as "fresh" to enforcement.
  if (!res.ok) throw new Error(`/v1/bots responded ${res.status}`);
  const payload = (await res.json()) as { data?: unknown[] } | unknown[] | null;
  const list: unknown[] | null = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.data)
      ? payload.data
      : null;
  if (!list) throw new Error("/v1/bots returned no bot list");
  const map = new Map<string, BotInfo>();
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const bot = entry as Record<string, unknown>;
    const slug = typeof bot.slug === "string" ? bot.slug : null;
    if (!slug) continue;
    map.set(slug, {
      slug,
      name: typeof bot.name === "string" ? bot.name : undefined,
      default_model:
        typeof bot.default_model === "string" ? bot.default_model : null,
      agent_backend:
        typeof bot.agent_backend === "string" ? bot.agent_backend : null,
      tags: Array.isArray(bot.tags) && bot.tags.every((tag) => typeof tag === "string")
        ? (bot.tags as string[])
        : null,
      include_in_global_search:
        typeof bot.include_in_global_search === "boolean" ? bot.include_in_global_search : null,
      ...(typeof bot.avatar_render === "string" ? { avatar_render: bot.avatar_render } : {}),
    });
  }
  return map;
}

export interface BotLookupOptions {
  /** Enforcement read: skip the TTL cache (an in-flight fetch is reused), so a
   *  tag change applies at once instead of after up to TTL_MS. A failed read
   *  yields no bots (every bot unknown, so checks fail restrictive), never the
   *  stale cached roster. */
  fresh?: boolean;
  /** Surface directory failures instead of a fallback, so callers can distinguish
   *  upstream unavailability from a bot absent in a successful roster. */
  throwOnError?: boolean;
}

async function getBotMap(options: BotLookupOptions = {}): Promise<Map<string, BotInfo>> {
  if (!options.fresh && cache && Date.now() - cache.fetchedAt < TTL_MS) {
    return cache.bots;
  }
  if (!pending) {
    pending = fetchBotMap()
      .then((bots) => {
        cache = { fetchedAt: Date.now(), bots };
        return bots;
      })
      .finally(() => {
        pending = null;
      });
  }
  try {
    return await pending;
  } catch (err) {
    console.error("[botInfo] failed to fetch /v1/bots:", err);
    if (options.throwOnError) throw err;
    // Display lookups may fall back to the last good roster; enforcement may not.
    return options.fresh ? new Map() : cache?.bots ?? new Map();
  }
}

export async function getBotInfo(slug: string, options?: BotLookupOptions): Promise<BotInfo | null> {
  if (!slug) return null;
  const map = await getBotMap(options);
  return map.get(slug) ?? null;
}

export async function getBotDefaultModel(
  slug: string,
): Promise<string | null> {
  const info = await getBotInfo(slug);
  return info?.default_model ?? null;
}

/** All configured bots with their tags (cached with the same TTL). Empty when llm-bawt is unreachable. */
export async function listBots(options?: BotLookupOptions): Promise<BotInfo[]> {
  return [...(await getBotMap(options)).values()];
}
