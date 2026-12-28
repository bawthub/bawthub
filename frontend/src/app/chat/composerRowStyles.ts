/**
 * TASK-3130 layout C: the composer's control row of bare icons (no circle, no
 * outline), 30px tall, 32-34px wide on phones and 38px on desktop. The width
 * follows the composer's container so a 360px phone row fits unclipped.
 * TASK-3614: in a call these give up a few pixels (down to 28px) before the row
 * can push End call past the box.
 */
export const COMPOSER_ICON_BUTTON =
  "touch-manipulation select-none relative flex h-[30px] w-[30px] @[22rem]/composer:w-[34px] @[40rem]/composer:w-[38px] min-w-7 shrink-[999] @[40rem]/composer:shrink-0 items-center justify-center rounded-lg text-white/70 transition-colors hover:bg-white/10 hover:text-white active:bg-white/15 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40 disabled:cursor-not-allowed";

/** A call button takes quick repeat taps as taps: no zoom, no text selection. lib/pressFeedback.ts lights it. */
export const CALL_PRESS = "touch-manipulation select-none";

/** The same slot while its menu is open. */
export const COMPOSER_ICON_BUTTON_OPEN = "bg-white/10 text-white";
