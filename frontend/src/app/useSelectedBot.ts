"use client";

/**
 * useSelectedBot — read the active bot from the URL.
 *
 * Single source of truth for any component rendered under a `/[surface]/[bot]`
 * route (chat, voice, avatar, …). The slug comes from `useParams`, which React
 * guarantees matches the rendered route segment — no state, no effects, no
 * race.
 *
 * Returns `null` when called from a non-bot-scoped route. Components that need
 * a "current bot" indicator on a non-bot route should fall back to
 * `useLastBot()`, or use the combined `useActiveBot()` helper exported below.
 */

import { useMemo } from "react";
import { useParams } from "@/lib/routing";
import {
  unsafeBotSlug,
  type BotSlug,
} from "@/lib/botSlug";
import { useLastBot } from "./useLastBot";

export function useSelectedBot(): BotSlug | null {
  const params = useParams<{ bot?: string | string[] }>();
  return useMemo(() => {
    const raw = Array.isArray(params?.bot) ? params.bot[0] : params?.bot;
    if (!raw) return null;
    const decoded = decodeURIComponent(raw).trim();
    if (!decoded) return null;
    // The route segment is validated by `BotShellLayout` before this hook ever
    // sees it — invalid slugs are redirected away. Safe to brand-cast.
    return unsafeBotSlug(decoded);
  }, [params]);
}

/**
 * Returns the bot for the current route if there is one, else the last-touched
 * bot saved in user prefs. Use on shared components rendered on both bot-scoped
 * and non-scoped routes (e.g. the global header).
 */
export function useActiveBot(): BotSlug | null {
  const fromRoute = useSelectedBot();
  const fromPrefs = useLastBot();
  return fromRoute ?? fromPrefs;
}
