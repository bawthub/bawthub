/**
 * TASK-2049: how tall the expanded bot rail's scroll strip may grow.
 *
 * The rail used to stop at a fixed 50/60dvh cap. Instead it now grows down to
 * just above the chat's scroll up/down controls (or the composer when those
 * aren't shown, or the bottom safe area off chat). The result is written to
 * `--bot-rail-fill` on the strip; `.bot-rail-scroll` still takes the MIN with
 * the iOS keyboard clamp `--app-bot-rail-max`, so an open keyboard always wins.
 * A short bot list stays content-sized because this is a max-height.
 */

/** Space kept between the rail's bottom edge and whatever sits below it. */
export const BOT_RAIL_FILL_GAP_PX = 8;
/** Never squeeze the strip below roughly two avatars. */
export const BOT_RAIL_MIN_PX = 96;
/** Fired when the controls/composer below the rail appear, move or go away. */
export const BOT_RAIL_BOUNDS_EVENT = "app:bot-rail-bounds";

export const SCROLL_CONTROLS_SELECTOR = "[data-chat-scroll-controls]";
export const BOTTOM_STACK_SELECTOR = "[data-chat-bottom-stack='true']";

export interface EdgeRect {
  top: number;
  right: number;
  width: number;
  height: number;
}

export function notifyBotRailBounds(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(BOT_RAIL_BOUNDS_EVENT));
}

/**
 * The obstacle under the rail: the rightmost visible element that starts below
 * the rail's top. In split view each pane has its own controls; the rightmost
 * pane's are the ones under the rail.
 */
function nearestBelow(rects: EdgeRect[], railTop: number, rail?: Pick<EdgeRect, "right" | "width">): EdgeRect | null {
  let best: EdgeRect | null = null;
  for (const rect of rects) {
    if (rect.width <= 0 || rect.height <= 0 || rect.top <= railTop) continue;
    // A navigator opened inward in the chat is not underneath the rail.
    // Only actual horizontal collision may shorten the rail.
    if (rail && (rect.right <= rail.right - rail.width || rect.right - rect.width >= rail.right)) continue;
    if (!best || rect.right > best.right) best = rect;
  }
  return best;
}

/** Y coordinate the rail must stay above: controls, else composer, else viewport bottom. */
export function botRailLimitBottom(
  railTop: number,
  controls: EdgeRect[],
  composers: EdgeRect[],
  viewportBottom: number,
  rail?: Pick<EdgeRect, "right" | "width">,
): number {
  const obstacle = nearestBelow(controls, railTop, rail) ?? nearestBelow(composers, railTop, rail);
  return obstacle ? Math.min(obstacle.top, viewportBottom) : viewportBottom;
}

/**
 * Max height for the scroll strip. `railTop` is where the strip starts and
 * `trailing` is everything the rail stacks below it (chat/threads/collapse).
 */
export function botRailFillHeight(railTop: number, trailing: number, limitBottom: number): number {
  return Math.max(BOT_RAIL_MIN_PX, Math.floor(limitBottom - BOT_RAIL_FILL_GAP_PX - railTop - trailing));
}

/**
 * Layout position of an element, ignoring its own transform. The controls
 * cluster slides up on entry, so a transformed rect would be off mid-animation.
 */
export function untransformedRect(el: HTMLElement): EdgeRect {
  const rect = el.getBoundingClientRect();
  const parent = el.offsetParent as HTMLElement | null;
  if (!parent) return rect;
  const parentRect = parent.getBoundingClientRect();
  return {
    top: parentRect.top + parent.clientTop + el.offsetTop,
    right: rect.right,
    width: el.offsetWidth,
    height: el.offsetHeight,
  };
}
