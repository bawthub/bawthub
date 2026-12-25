import { useMemo } from "react";
import { usePreferences } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

/**
 * Preference key holding the user's custom bot order. Shared single source of
 * truth for "the order the botbar uses" — consumed by the botbar
 * (FloatingBotList), the bot dropdown (BotDropdown), and the task Assign-Bot
 * picker (BotSelector).
 */
export const BOT_ORDER_KEY = ACCOUNT_PREF_KEYS.botOrder;

/**
 * Sort bots by the user's saved botbar order. Bots absent from the saved order
 * keep their natural position after the ordered ones — identical behaviour to
 * the botbar and bot dropdown. Returns a new array; the input is not mutated.
 */
export function sortBySavedOrder<T extends { slug: string }>(
  bots: T[],
  botOrder: string[],
): T[] {
  if (botOrder.length === 0) return [...bots];
  return [...bots].sort((a, b) => {
    const ia = botOrder.indexOf(a.slug);
    const ib = botOrder.indexOf(b.slug);
    const oa = ia >= 0 ? ia : botOrder.length + bots.indexOf(a);
    const ob = ib >= 0 ? ib : botOrder.length + bots.indexOf(b);
    return oa - ob;
  });
}

/** The saved botbar order array (`bawthub-bot-order`) from preferences. */
export function useBotOrder(): string[] {
  const prefs = usePreferences();
  const raw = prefs.get<string[]>(BOT_ORDER_KEY, []);
  return useMemo(() => (Array.isArray(raw) ? raw : []), [raw]);
}
