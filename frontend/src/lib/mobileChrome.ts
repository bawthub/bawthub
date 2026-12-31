// Mobile chrome that scrolls away with the content (TASK-1491).
//
// The chrome moves by exactly the distance scrolled, up to its own height, and
// comes back the same way at the top (Material AppBarLayout's `scroll` flag).
// It moves by transform only. Nothing that sizes a scroller changes while
// scrolling, so the scroll range never shifts under the finger. A height
// collapse would reflow the scroller, move scrollTop and re-trigger itself.
//
// Each element opts in with MOBILE_CHROME_ATTR:
// - "slide": moves off with the offset; inert once the chrome is collapsed.
// - "pin": moves with the offset but stays usable (the board's pager tabs,
//   which end pinned under the app nav).
// - "sticky": a sticky bar under the chrome; its `top` subtracts the offset
//   through MOBILE_CHROME_OFFSET_VAR so it follows the chrome up.
//
// One scroll surface drives the offset at a time. The second menu drives it
// from page scrolling unless a surface with its own scroller (the board)
// claims it.

/** The chrome only scrolls away in a phone-width window, never beside a chat on a wide one. */
export const MOBILE_CHROME_QUERY = "(max-width: 767px)";
export const MOBILE_CHROME_ATTR = "data-mobile-chrome";
export type MobileChromePart = "slide" | "pin" | "sticky";
export const MOBILE_CHROME_OFFSET_VAR = "--mobile-chrome-offset";
/** Settle time when the offset jumps (a board column switch), not while scrolling. */
export const MOBILE_CHROME_SETTLE_MS = 200;

/**
 * How far the chrome has moved off: the scroll position, 1:1, up to `limit`.
 * iOS rubber-banding reports scrollTop below 0 and past the end, and the
 * clamp to the real scroll range keeps that bounce from moving the chrome.
 */
export function chromeOffset(scrollTop: number, maxScroll: number, limit: number): number {
  const top = Math.min(Math.max(scrollTop, 0), Math.max(maxScroll, 0));
  return Math.min(top, Math.max(limit, 0));
}

/** The chrome offset for a scroll container. */
export function scrollerChromeOffset(scroller: HTMLElement, limit: number): number {
  return chromeOffset(scroller.scrollTop, scroller.scrollHeight - scroller.clientHeight, limit);
}

let owners = 0;

/** Take the offset from page scrolling; call the returned release on unmount. */
export function claimMobileChrome(): () => void {
  owners += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    owners -= 1;
    writeMobileChromeOffset(0);
  };
}

export function mobileChromeClaimed(): boolean {
  return owners > 0;
}

/** Jumps (not scrolling) ease unless the user asked for reduced motion. */
export function settleTransition(property: string, animate: boolean): string {
  return animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? `${property} ${MOBILE_CHROME_SETTLE_MS}ms ease-out`
    : "";
}

/**
 * Move every chrome part to `offset` px. `collapsed` (the whole chrome is
 * off-screen) makes the slide parts inert. `animate` eases a jump.
 */
export function writeMobileChromeOffset(
  offset: number,
  { collapsed = false, animate = false }: { collapsed?: boolean; animate?: boolean } = {},
): void {
  const px = offset > 0 ? `${offset}px` : "";
  const transition = settleTransition("transform", animate);
  for (const el of document.querySelectorAll<HTMLElement>(`[${MOBILE_CHROME_ATTR}]`)) {
    const part = el.getAttribute(MOBILE_CHROME_ATTR) as MobileChromePart;
    if (part === "sticky") {
      if (px) el.style.setProperty(MOBILE_CHROME_OFFSET_VAR, px);
      else el.style.removeProperty(MOBILE_CHROME_OFFSET_VAR);
      continue;
    }
    el.style.transition = transition;
    // No transform at rest: a transform makes a containing block and a
    // stacking context, which the resting layout should not carry.
    el.style.transform = px ? `translate3d(0, -${px}, 0)` : "";
    if (part === "slide") el.inert = collapsed && offset > 0;
  }
}
