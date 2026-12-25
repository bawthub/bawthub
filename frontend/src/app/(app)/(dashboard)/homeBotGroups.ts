/** Respect the shared hidden-bot preference without trusting persisted data's shape. */
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
export function visibleHomeBots<T extends { slug: string }>(bots: T[], hidden: unknown): T[] {
  const hiddenSlugs = new Set(Array.isArray(hidden) ? hidden : []);
  return bots.filter((bot) => !hiddenSlugs.has(bot.slug));
}

/**
 * Working bots first, then most recently active. Activity is the latest turn
 * *start*, so a long-running turn would otherwise sink below a bot that started
 * and finished a short turn since. Saved order breaks ties and places bots
 * outside the activity window.
 */
export function sortBotsByRecentActivity<T extends { slug: string }>(
  bots: T[],
  activity: ReadonlyMap<string, string>,
  working: ReadonlySet<string> = new Set(),
): T[] {
  const time = (slug: string) => {
    const value = activity.get(slug);
    const parsed = value ? Date.parse(value) : NaN;
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const rank = (slug: string) => (working.has(slug) ? 1 : 0);
  return [...bots].sort((a, b) => rank(b.slug) - rank(a.slug) || time(b.slug) - time(a.slug));
}

/**
 * Home pins (TASK-1668): a per-user preference that keeps chosen bots at the
 * front of Home's activity order. Not the bot bar's saved order, and not the
 * split-view chat-pane pin.
 */
export const HOME_PINNED_BOTS_KEY = ACCOUNT_PREF_KEYS.homePinnedBots;

/** Saved pins as unique non-empty slugs; anything malformed reads as none. */
export function readHomePins(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const value of raw) {
    if (typeof value === "string" && value.trim() && !seen.has(value)) seen.add(value);
  }
  return [...seen];
}

/** Add or remove one pin; the newest pin goes last so earlier pins keep their place. */
export function toggleHomePin(raw: unknown, slug: string): string[] {
  const pins = readHomePins(raw);
  return pins.includes(slug) ? pins.filter((pin) => pin !== slug) : [...pins, slug];
}

/**
 * Pinned bots first, then the rest, each partition keeping the order it was
 * given (working-first, recent activity, saved order). A pinned idle bot stays
 * ahead of an unpinned working one. Pins for bots not in `bots` (removed or
 * hidden) are ignored.
 */
export function pinnedFirst<T extends { slug: string }>(bots: T[], pins: readonly string[]): T[] {
  if (pins.length === 0) return bots;
  const pinned = new Set(pins);
  return [...bots.filter((bot) => pinned.has(bot.slug)), ...bots.filter((bot) => !pinned.has(bot.slug))];
}
