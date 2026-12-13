/**
 * TASK-3130 layout C: the composer's control row of bare icons (no circle, no
 * outline), 30px tall, 32-34px wide on phones and 38px on desktop. The width
 * follows the composer's container so a 360px phone row fits unclipped.
 */
export const COMPOSER_ICON_BUTTON =
  "touch-manipulation select-none relative flex h-[30px] w-[30px] @[22rem]/composer:w-[34px] @[40rem]/composer:w-[38px] shrink-0 items-center justify-center rounded-lg text-white/70 transition-colors hover:bg-white/10 hover:text-white active:bg-white/15 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40 disabled:cursor-not-allowed";

/** The same slot while its menu is open. */
export const COMPOSER_ICON_BUTTON_OPEN = "bg-white/10 text-white";
