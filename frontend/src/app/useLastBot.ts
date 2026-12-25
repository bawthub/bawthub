"use client";

/**
 * useLastBot — read the last-touched bot from user prefs.
 *
 * Pure read. Never writes: `useSetSelectedBot` is the one writer.
 *
 * Useful for components rendered on non-bot routes (e.g. global header,
 * dashboard tiles) that want to link to "your bot" — they read this and build
 * `/chat/<slug>` links from it.
 */

import { unsafeBotSlug, type BotSlug } from "@/lib/botSlug";
import { usePreferences } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

export function useLastBot(): BotSlug | null {
  const saved = usePreferences().get<string>(ACCOUNT_PREF_KEYS.selectedBot, "");
  const trimmed = saved.trim();
  return trimmed ? unsafeBotSlug(trimmed) : null;
}
