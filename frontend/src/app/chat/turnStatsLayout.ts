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
/** TASK-3614: the route ("Sub") after the provider icon. A phone-width row gives
 *  its room to the model label instead; the icon stays and the full name is in
 *  the title and the details panel. */
export const STATS_PROVIDER_ROUTE = "hidden min-w-0 truncate @min-[25.5rem]/stats:block";
/** TASK-3614: the context percent after the token figure; a phone-width row keeps
 *  "93.9k" (its color still warns at 60%) and the percent stays in the title and panel. */
export const STATS_CONTEXT_PCT_INLINE = "hidden @min-[25.5rem]/stats:inline";

/** Compact route qualifier for the one-line stats row; full text stays in titles. */
export function compactStatsRoute(route: string): string {
  return route.replace(/\b([Ss])ubscription\b/g, "$1ub");
}

/** TASK-3062: a " · " between consecutive facts. */
export const STATS_DOTS =
  // A display:none item draws no ::before, so width-gated items need no exclusion.
  "[&>*+*]:before:mr-1 [&>*+*]:before:text-white/35 [&>*+*]:before:content-['·']";

/** TASK-3062: dots between the receipt's two groups sit in the gap, so a group
 *  that wraps to a new line starts clean — its dot falls outside and is clipped. */
export const STATS_DOTS_WRAP =
  "overflow-x-clip gap-x-3 [&>*+*]:relative [&>*+*]:before:absolute [&>*+*]:before:-left-2 [&>*+*]:before:text-white/35 [&>*+*]:before:content-['·']";

/** Each banner group is its own tap target (metrics → turn usage, provider → plan quota). */
export const STATS_GROUP_BUTTON =
  "flex min-h-7 min-w-0 max-w-full flex-nowrap items-center rounded-md px-1 py-0.5 transition-colors enabled:cursor-pointer enabled:hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:outline-cyan-300";
/** The group whose panel is open keeps the hover lift. */
export const STATS_GROUP_OPEN = "bg-white/[0.04]";

/** Preserve essential metrics; the provider's model label absorbs width pressure. */
export const STATS_METRICS_ROW = "w-auto shrink-0 justify-start";
export const STATS_PROVIDER_ROW = "ml-auto w-auto shrink justify-end text-right";

/** Receipt buttons (reply and user message rows): 16 px icons in 28 px targets (TASK-3062). */
export const RECEIPT_BUTTONS =
  "[&>button]:inline-flex [&>button]:size-7 [&>button]:shrink-0 [&>button]:items-center [&>button]:justify-center [&>button]:rounded-md [&>button>svg]:size-4";
