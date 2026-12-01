/**
 * Both tap targets stay on one row. Reveal optional details only as their shared
 * container grows; the provider's model label takes any remaining width and
 * truncates (the full model remains in its title and details popover).
 * Full literals let Tailwind's scanner see the container-query classes.
 */
export const STATS_WIDE_INLINE = "hidden @min-[48rem]/stats:inline";
export const STATS_WIDE_INLINE_FLEX = "hidden @min-[36rem]/stats:inline-flex";
/** Provider name before the route ("Anthropic · Sub"): shown once the row has
 *  room for it, well before the other wide-only details. */
export const STATS_PROVIDER_NAME_INLINE = "hidden @min-[30rem]/stats:inline";

/** Compact route qualifier for the one-line stats row; full text stays in titles. */
export function compactStatsRoute(route: string): string {
  return route.replace(/\b([Ss])ubscription\b/g, "$1ub");
}

/** Each banner group is its own tap target (metrics → turn usage, provider → plan quota). */
export const STATS_GROUP_BUTTON =
  "flex min-h-11 min-w-0 max-w-full flex-nowrap items-center rounded-md px-1.5 py-1 transition-colors enabled:cursor-pointer enabled:hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:outline-cyan-300";
/** The group whose panel is open keeps the hover lift. */
export const STATS_GROUP_OPEN = "bg-white/[0.04]";

/** Preserve essential metrics; the provider's model label absorbs width pressure. */
export const STATS_METRICS_ROW = "w-auto shrink-0 justify-start";
export const STATS_PROVIDER_ROW = "ml-auto w-auto shrink justify-end text-right";
