/** Width required for a single tool card's internal two-pane layout. */
export const TOOL_SPLIT_PANE_MIN_WIDTH = 600;

/** Width required before two complete tool cards may share one row. */
export const TOOL_CARD_GROUP_MIN_WIDTH = 1000;

/** Cards holding only pictures need less room: two share a row from here, four from the next. */
export const PICTURE_CARDS_TWO_MIN_WIDTH = 690;
export const PICTURE_CARDS_FOUR_MIN_WIDTH = 1390;

/** Every group width at which a grid changes, narrowest first. */
export const TOOL_GROUP_WIDTHS = [PICTURE_CARDS_TWO_MIN_WIDTH, TOOL_CARD_GROUP_MIN_WIDTH, PICTURE_CARDS_FOUR_MIN_WIDTH] as const;

/**
 * Grid classes for one run of same-name cards; `step` is how many of
 * TOOL_GROUP_WIDTHS the group clears.
 *
 * A picture tool's run always has its picture columns, even with one card, so a
 * picture card keeps the place it first took when others join (TASK-4809). Its
 * other cards (text, mixed, failed) span what they would take in a text run.
 * A call still being written that doesn't say yet which it is (`unsure`) goes by
 * the card before it: beside a picture it takes a picture's place, so it need not
 * move there once its file name is whole (TASK-5076).
 */
export function toolGroupColumns(step: number, count: number, pictures: boolean): string {
  const paired = count >= 2 && step >= 2;
  if (!pictures || step === 0) return paired ? "grid-cols-2" : "grid-cols-1";
  const own = "[&>[data-tool-pictures=true]]:col-span-1"
    + " [&>[data-tool-pictures=true]+[data-tool-pictures=unsure]:not([data-tool-expanded=true])]:col-span-1";
  // `own` also keeps an unsure card in place through its running preview, so every width needs it.
  if (step < 3) return `grid-cols-2 ${paired ? "" : "[&>*]:col-span-full "}${own}`;
  return `grid-cols-4 ${paired ? "[&>*]:col-span-2" : "[&>*]:col-span-full"} ${own}`;
}
