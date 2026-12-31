"use client";

import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { isListedBot } from "./botTags";
import { useLastKnown } from "./lastKnown";

/** Shared bot shape — superset of fields used across consumers. */
export interface BotRecord {
  slug: string;
  name: string;
  description?: string;
  default_voice?: string | null;
  /** Voice the bot speaks with: default_voice ?? global default (TASK-1702).
   *  Null = no voice. Read it through `botVoice` in `@/app/chat/voice/botVoice`. */
  effective_voice?: string | null;
  effective_voice_source?: "bot" | "global" | null;
  color?: string | null;
  /** `color`, or the stable color message envelopes use when it's unset (TASK-2732). */
  display_color?: string | null;
  /** Optional Rich color name for the llm-bawt CLI (TASK-2028); null = derived from `color`. */
  cli_color?: string | null;
  /** Emoji character or image URL used as the bot's avatar. Null/undefined = gradient fallback. */
  avatar?: string | null;
  /** Self-hosted render of `avatar` as a data: URL (Twemoji SVG for emoji,
   *  small WebP for images), resolved server-side at assignment time so the
   *  UI never fetches an avatar from an external CDN. Null = native fallback. */
  avatar_render?: string | null;
  /** Set when the bot has a portrait, and changes with it. Draw it with `BotPortrait`. */
  portrait?: string | null;
  agent_backend?: string | null;
  /** Steer capabilities a new run of this bot would bind (llm-bawt TASK-1243),
   *  a hint only: an in-flight run's own caps decide. Absent on older llm-bawt;
   *  read it through `resolveSteerCaps` in `@/app/chat/stream/steerCaps`. */
  steer_capabilities?: string[];
  agent_backend_config?: {
    session_key?: string;
    [key: string]: unknown;
  } | null;
  /** Active persona override (persona id). Null/undefined = base system_prompt. See TASK-477. */
  prompt_override_id?: number | null;
  /** Configured model id for the bot, e.g. "zai-glm-5.2" (from /v1/bots default_model). */
  default_model?: string | null;
  /** Normalized execution route selected for this bot. */
  endpoint_id?: number | null;
  /** Harness used to filter compatible normalized endpoints. */
  harness?: string | null;
  voice_optimized?: boolean;
  tts_mode?: boolean;
  include_summaries?: boolean;
  uses_tools?: boolean;
  include_in_global_search?: boolean;
  /** Assigned bot tags (TASK-1329), sorted. Null = tags unreadable, never "no tags". See `@/lib/botTags`. */
  tags?: string[] | null;
  /** What its role tags let it do, sorted, e.g. "coordinate". Null = unreadable. */
  capabilities?: string[] | null;
  /** Made by `bawt-testbot`: starts hidden in bot lists. See `@/lib/hiddenBots`. */
  test_bot?: boolean;
  /** Retired slugs that resolve to this bot (llm-bawt TASK-1900), cleaned form.
   *  Null = unreadable: unknown routes then fail closed as unavailable. */
  aliases?: string[] | null;
}

export interface UseBotsOptions {
  /** Keep bots tagged `inactive` (the bot editor). Every other list hides them. */
  includeInactive?: boolean;
}

/** The roster a list shows: inactive bots are hidden unless the caller opts in. */
export function visibleBots(bots: BotRecord[], options: UseBotsOptions = {}): BotRecord[] {
  return options.includeInactive ? bots : bots.filter(isListedBot);
}

/**
 * The one rule for "is this an agent bot": a non-empty `agent_backend` other
 * than "default". Agent bots run multi-turn through a bridge (SSE activity);
 * everything else is a single-turn HTTP chat bot.
 */
export function isAgentBot(bot: Pick<BotRecord, "agent_backend"> | null | undefined): boolean {
  const backend = (bot?.agent_backend ?? "").trim();
  return backend.length > 0 && backend !== "default";
}

export const BOTS_QUERY_KEY = ["bots"] as const;
const EMPTY_BOTS: BotRecord[] = [];

export async function fetchBots(): Promise<BotRecord[]> {
  const res = await fetch("/api/chat/bots");
  if (!res.ok) throw new Error(`Bot lookup failed (${res.status})`);
  const payload = await res.json();
  if (!Array.isArray(payload?.data)) throw new Error("Invalid bot lookup response");
  // Preserve the last good roster/presentation on transient refresh failures.
  return payload.data as BotRecord[];
}

/** Put a bot's new portrait version (null once removed) in the cached roster, so every open page draws it without a read. */
export function setBotPortrait(client: QueryClient, slug: string, portrait: string | null) {
  client.setQueryData<BotRecord[]>(BOTS_QUERY_KEY, (bots) =>
    bots?.map((bot) => (bot.slug === slug ? { ...bot, portrait } : bot)));
}

/**
 * `bot_profile_changed`: a portrait change carries its new version, and nothing else in the roster changed.
 * Any other change reads the roster again.
 */
export function applyBotProfileChanged(client: QueryClient, detail: unknown) {
  const { bot_id: slug, portrait } = (detail ?? {}) as { bot_id?: string; portrait?: string | null };
  if (slug && portrait !== undefined) setBotPortrait(client, slug, portrait);
  else void client.invalidateQueries({ queryKey: BOTS_QUERY_KEY });
}

/** The bots a list shows, from what this browser last saw until the roster is read. For drawing only, never to decide that a bot is gone. */
export function useBotsToDraw() {
  const { bots, isLoading, error } = useBots();
  const last = useLastKnown("bots", isLoading || error ? undefined : bots);
  const drawn = isLoading ? last ?? bots : bots;
  return { bots: drawn, isLoading: isLoading && drawn.length === 0 };
}

/**
 * React-Query cached hook for the bots list.
 * - staleTime 5 min → one fetch shared across every component on the page.
 * - gcTime 10 min → survives route changes.
 * - Call `invalidateBots()` (from the returned tuple) or dispatch
 *   `window "app:bots-updated"` to force a refetch.
 * - Bots tagged `inactive` are hidden unless `{ includeInactive: true }`.
 */
export function useBots(options: UseBotsOptions = {}) {
  const qc = useQueryClient();
  const includeInactive = options.includeInactive === true;

  const { data: allBots = EMPTY_BOTS, isLoading, isFetching, error, errorUpdateCount } = useQuery<BotRecord[]>({
    queryKey: BOTS_QUERY_KEY,
    queryFn: fetchBots,
    staleTime: 5 * 60_000,  // 5 min — single-user, bots rarely change; invalidateBots() forces refetch
    gcTime: 10 * 60_000,   // 10 min — survive long navigation gaps
  });

  /** Force-refetch the bots list (e.g. after editing bots). */
  const invalidateBots = useCallback(
    () => qc.invalidateQueries({ queryKey: BOTS_QUERY_KEY }),
    [qc],
  );

  const bots = useMemo(() => visibleBots(allBots, { includeInactive }), [allBots, includeInactive]);

  return { bots, isLoading, isFetching, error, initialLookupFailed: allBots === EMPTY_BOTS && errorUpdateCount > 0, invalidateBots };
}

/**
 * Find a single bot by slug from the cached list. An inactive bot still
 * resolves (its chat, task chips and approvals keep their identity); the
 * returned `bots` list hides inactive bots like `useBots()`.
 */
export function useBotBySlug(slug: string | null | undefined) {
  const { bots: allBots, ...rest } = useBots({ includeInactive: true });
  const bot = slug ? allBots.find((b) => b.slug === slug) ?? null : null;
  const bots = useMemo(() => visibleBots(allBots), [allBots]);
  return { bot, bots, ...rest };
}
