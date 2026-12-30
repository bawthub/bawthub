/**
 * Both tap targets stay on one row. Reveal optional details only as their shared
 * container grows; the provider's model label takes any remaining width and
 * truncates (the full model remains in its title and details popover).
 * Full literals let Tailwind's scanner see the container-query classes.
 */
export const STATS_WIDE_INLINE = "hidden @min-[48rem]/stats:inline";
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
export const STATS_METRICS_ROW =
  "w-auto shrink-0 justify-start @max-[25.5rem]/stats:gap-x-0.5 @max-[25.5rem]/stats:[&>*+*]:before:mr-0.5";
export const STATS_PROVIDER_ROW = "ml-auto w-auto shrink justify-end text-right @max-[25.5rem]/stats:gap-x-0.5";

/** What a narrow row shows instead of a STATS_CONTEXT_PCT_INLINE text. */
export const STATS_NARROW_ONLY = "@min-[25.5rem]/stats:hidden";
/** The room a narrow row keeps for a balance before it shows the tokens: the widest under $100, an estimate. */
export const STATS_BALANCE_ROOM = "≈ $00.00 left";

/** The balance or quota text. On a narrow row words that don't fit end in an
 *  ellipsis (full text in the title and panel) instead of sliding under the time;
 *  an amount of money hides whole instead (narrowFit). */
export const STATS_QUOTA_TEXT =
  "shrink-0 whitespace-nowrap @max-[25.5rem]/stats:min-w-0 @max-[25.5rem]/stats:shrink @max-[25.5rem]/stats:truncate";

/** Receipt buttons (reply and user message rows): 16 px icons in 28 px targets (TASK-3062). */
export const RECEIPT_BUTTONS =
  "[&>button]:inline-flex [&>button]:size-7 [&>button]:shrink-0 [&>button]:items-center [&>button]:justify-center [&>button]:rounded-md [&>button>svg]:size-4";

/**
 * TASK-3614: the narrow footer is one line beside the buttons, so optional facts
 * show only where they fit whole. Their width depends on the text (a long model
 * name, one or two quota windows), so each picks the first step of this ladder
 * that holds everything up to and including it. Dropped facts are in the panels.
 */
const STATS_LADDER: ReadonlyArray<readonly [number, string]> = [
  [6.5, "hidden @min-[6.5rem]/stats:inline"],
  [6.75, "hidden @min-[6.75rem]/stats:inline"],
  [7, "hidden @min-[7rem]/stats:inline"],
  [7.25, "hidden @min-[7.25rem]/stats:inline"],
  [7.5, "hidden @min-[7.5rem]/stats:inline"],
  [7.75, "hidden @min-[7.75rem]/stats:inline"],
  [8, "hidden @min-[8rem]/stats:inline"],
  [8.25, "hidden @min-[8.25rem]/stats:inline"],
  [8.5, "hidden @min-[8.5rem]/stats:inline"],
  [8.75, "hidden @min-[8.75rem]/stats:inline"],
  [9, "hidden @min-[9rem]/stats:inline"],
  [9.25, "hidden @min-[9.25rem]/stats:inline"],
  [9.5, "hidden @min-[9.5rem]/stats:inline"],
  [9.75, "hidden @min-[9.75rem]/stats:inline"],
  [10, "hidden @min-[10rem]/stats:inline"],
  [10.25, "hidden @min-[10.25rem]/stats:inline"],
  [10.5, "hidden @min-[10.5rem]/stats:inline"],
  [10.75, "hidden @min-[10.75rem]/stats:inline"],
  [11, "hidden @min-[11rem]/stats:inline"],
  [11.25, "hidden @min-[11.25rem]/stats:inline"],
  [11.5, "hidden @min-[11.5rem]/stats:inline"],
  [11.75, "hidden @min-[11.75rem]/stats:inline"],
  [12, "hidden @min-[12rem]/stats:inline"],
  [12.25, "hidden @min-[12.25rem]/stats:inline"],
  [12.5, "hidden @min-[12.5rem]/stats:inline"],
  [12.75, "hidden @min-[12.75rem]/stats:inline"],
  [13, "hidden @min-[13rem]/stats:inline"],
  [13.25, "hidden @min-[13.25rem]/stats:inline"],
  [13.5, "hidden @min-[13.5rem]/stats:inline"],
  [13.75, "hidden @min-[13.75rem]/stats:inline"],
  [14, "hidden @min-[14rem]/stats:inline"],
  [14.25, "hidden @min-[14.25rem]/stats:inline"],
  [14.5, "hidden @min-[14.5rem]/stats:inline"],
  [14.75, "hidden @min-[14.75rem]/stats:inline"],
  [15, "hidden @min-[15rem]/stats:inline"],
  [15.25, "hidden @min-[15.25rem]/stats:inline"],
  [15.5, "hidden @min-[15.5rem]/stats:inline"],
  [15.75, "hidden @min-[15.75rem]/stats:inline"],
  [16, "hidden @min-[16rem]/stats:inline"],
  [16.25, "hidden @min-[16.25rem]/stats:inline"],
  [16.5, "hidden @min-[16.5rem]/stats:inline"],
  [16.75, "hidden @min-[16.75rem]/stats:inline"],
  [17, "hidden @min-[17rem]/stats:inline"],
  [17.25, "hidden @min-[17.25rem]/stats:inline"],
  [17.5, "hidden @min-[17.5rem]/stats:inline"],
  [17.75, "hidden @min-[17.75rem]/stats:inline"],
  [18, "hidden @min-[18rem]/stats:inline"],
  [18.25, "hidden @min-[18.25rem]/stats:inline"],
  [18.5, "hidden @min-[18.5rem]/stats:inline"],
  [18.75, "hidden @min-[18.75rem]/stats:inline"],
  [19, "hidden @min-[19rem]/stats:inline"],
  [19.25, "hidden @min-[19.25rem]/stats:inline"],
  [19.5, "hidden @min-[19.5rem]/stats:inline"],
  [19.75, "hidden @min-[19.75rem]/stats:inline"],
  [20, "hidden @min-[20rem]/stats:inline"],
  [20.25, "hidden @min-[20.25rem]/stats:inline"],
  [20.5, "hidden @min-[20.5rem]/stats:inline"],
  [20.75, "hidden @min-[20.75rem]/stats:inline"],
  [21, "hidden @min-[21rem]/stats:inline"],
  [21.25, "hidden @min-[21.25rem]/stats:inline"],
  [21.5, "hidden @min-[21.5rem]/stats:inline"],
  [21.75, "hidden @min-[21.75rem]/stats:inline"],
  [22, "hidden @min-[22rem]/stats:inline"],
  [22.25, "hidden @min-[22.25rem]/stats:inline"],
  [22.5, "hidden @min-[22.5rem]/stats:inline"],
  [22.75, "hidden @min-[22.75rem]/stats:inline"],
  [23, "hidden @min-[23rem]/stats:inline"],
  [23.25, "hidden @min-[23.25rem]/stats:inline"],
  [23.5, "hidden @min-[23.5rem]/stats:inline"],
  [23.75, "hidden @min-[23.75rem]/stats:inline"],
  [24, "hidden @min-[24rem]/stats:inline"],
  [24.25, "hidden @min-[24.25rem]/stats:inline"],
  [24.5, "hidden @min-[24.5rem]/stats:inline"],
  [24.75, "hidden @min-[24.75rem]/stats:inline"],
  [25, "hidden @min-[25rem]/stats:inline"],
  [25.25, "hidden @min-[25.25rem]/stats:inline"],
  [25.5, "hidden @min-[25.5rem]/stats:inline"],
];

/** Classes that show a fact once the row is `px` wide; from 25.5 rem the wide rules take over. */
export function statsShowFrom(px: number): string {
  return (STATS_LADDER.find(([rem]) => rem * 16 >= px) ?? STATS_LADDER[STATS_LADDER.length - 1])[1];
}

const charWidths = new Map<string, number>();
let charRuler: CanvasRenderingContext2D | null | undefined;

/** Width of `text` in the stats type (13 px medium, tabular digits). Measured in
 *  the reader's own font, since system fonts differ by several pixels a fact. */
export function statsTextWidth(text: string): number {
  if (charRuler === undefined && typeof document !== "undefined") {
    charRuler = document.createElement("canvas").getContext?.("2d") ?? null;
    if (charRuler) charRuler.font = `500 13px ${getComputedStyle(document.body).fontFamily}`;
  }
  let px = 0;
  for (const raw of text) {
    const ch = /[0-9]/.test(raw) ? "0" : raw;
    let width = charWidths.get(ch);
    if (width === undefined) {
      width = charRuler?.measureText(ch).width || (/[MWmw%≈]/.test(ch) ? 11.5 : /[\s.,:;/|'()iljtfrI-]/.test(ch) ? 4.5 : 8);
      charWidths.set(ch, width);
    }
    px += width;
  }
  return px;
}

/** Dots and gaps between facts in the narrow row, and the space around them. */
export const STATS_FACT_GAP = 8;
export const STATS_PROVIDER_GAP = 8;
export const STATS_NARROW_CHROME = 34; // two 8 px paddings, the 4 px gap between them, the 14 px icon

/** "week" gives up its middle ("wk") before a narrow row gives up the tokens. */
export const statsShortWeek = (text: string): string => text.replace(/week/g, "wk");

/** Narrow rows: each group is a faint pill, so it reads as something to tap; the pills replace the dot between them. */
export const STATS_NARROW_PILLS =
  "@max-[25.5rem]/stats:gap-x-1 @max-[25.5rem]/stats:[&>button:enabled]:bg-white/[0.07] @max-[25.5rem]/stats:[&>button+button]:before:hidden @max-[25.5rem]/stats:[&>span]:before:-left-1";
