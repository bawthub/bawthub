import { useCallback, useMemo } from "react";
import { usePreferences } from "./preferences";
import { ACCOUNT_PREF_KEYS } from "./prefKeys";

/** What decides whether a bot list hides a bot. */
type ListedBot = { slug: string; test_bot?: boolean };

/** Saved bot IDs; anything malformed reads as none. */
function savedIds(raw: unknown): Set<string> {
  return new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : []);
}

/**
 * The bots this person's lists hide until "Show hidden". A test bot starts
 * hidden and is out only once they pick "Show bot" (TASK-4675); every other
 * bot starts shown and is hidden only by "Hide bot".
 */
export function hiddenBotIds(bots: readonly ListedBot[], hidden: unknown, shown: unknown): Set<string> {
  const hiddenIds = savedIds(hidden);
  const shownIds = savedIds(shown);
  return new Set(bots
    .filter((bot) => hiddenIds.has(bot.slug) || (bot.test_bot === true && !shownIds.has(bot.slug)))
    .map((bot) => bot.slug));
}

/** Both saved lists after hiding a shown bot or showing a hidden one. */
export function toggledBotHiding(bot: ListedBot, hidden: unknown, shown: unknown): { hidden: string[]; shown: string[] } {
  const show = hiddenBotIds([bot], hidden, shown).has(bot.slug);
  const hiddenIds = savedIds(hidden);
  const shownIds = savedIds(shown);
  hiddenIds.delete(bot.slug);
  shownIds.delete(bot.slug);
  if (show && bot.test_bot) shownIds.add(bot.slug);
  if (!show && !bot.test_bot) hiddenIds.add(bot.slug);
  return { hidden: [...hiddenIds], shown: [...shownIds] };
}

/** The hidden bots among `bots`, and "Hide bot"/"Show bot" for one of them. */
export function useHiddenBots(bots: readonly ListedBot[]) {
  const prefs = usePreferences();
  const hidden = prefs.get<unknown>(ACCOUNT_PREF_KEYS.hiddenBots, null);
  const shown = prefs.get<unknown>(ACCOUNT_PREF_KEYS.shownTestBots, null);
  const hiddenBots = useMemo(() => hiddenBotIds(bots, hidden, shown), [bots, hidden, shown]);
  const toggleHideBot = useCallback((slug: string) => {
    const bot = bots.find((one) => one.slug === slug);
    if (!bot) return;
    const next = toggledBotHiding(bot, hidden, shown);
    prefs.set(ACCOUNT_PREF_KEYS.hiddenBots, next.hidden);
    if (bot.test_bot) prefs.set(ACCOUNT_PREF_KEYS.shownTestBots, next.shown);
  }, [bots, hidden, shown, prefs]);
  return { hiddenBots, toggleHideBot };
}
