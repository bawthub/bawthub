// TASK-1491: the phone board's chrome scrolls away with the active column.
//
// The second menu, the Tasks toolbar, the fleet strip and the pager tabs move
// up as one block by exactly the distance the active column scrolls, until the
// tabs reach the app nav and pin there (lib/mobileChrome). Nothing that sizes
// a column changes while it scrolls; only transforms, the column's clip and
// its frame layer move.
//
// To leave no gap where the chrome was, the column strip reaches up under the
// chrome to the app nav at all times (BOARD_CHROME_INSET_VAR, a pull-up margin
// matched by the card stack's top padding), so cards rest exactly where they
// did, and every column can scroll the chrome's whole travel. Each column is clipped to its frame, and the frame's top rides up with
// the chrome. Cards show only inside the frame and never under the chrome.

import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { SECONDARY_NAV_PORTAL_ID } from "@/app/SecondaryNav";
import {
  MOBILE_CHROME_ATTR,
  MOBILE_CHROME_QUERY,
  claimMobileChrome,
  scrollerChromeOffset,
  settleTransition,
  writeMobileChromeOffset,
} from "@/lib/mobileChrome";
import { BOARD_CHROME_INSET_VAR, BOARD_CHROME_TRAVEL_VAR } from "./BoardColumn";
import { BOARD_FRAME_ATTR, CARD_SCROLL_ATTR } from "./boardDrop";

/** BoardColumn's frame radius (rounded-2xl), kept on the clip. */
const FRAME_RADIUS = "1rem";

/** The top an element would have without its current transform. */
const restingTop = (el: Element) =>
  el.getBoundingClientRect().top - new DOMMatrixReadOnly(getComputedStyle(el).transform).m42;

/** inset: strip pull-up (app nav bottom to resting strip top). limit: chrome travel (to resting tabs top). */
type BoardChromeGeometry = { inset: number; limit: number };
const FLAT: BoardChromeGeometry = { inset: 0, limit: 0 };

/** Move the chrome, each column's clip and its frame to the active column's scroll. */
function writeBoardChrome(strip: HTMLElement | null, active: string, geometry: BoardChromeGeometry, animate: boolean) {
  const columns = strip?.querySelectorAll<HTMLElement>("[data-lane]") ?? [];
  // Side by side (task-cards and up) the chrome stays put.
  const pager = window.matchMedia(MOBILE_CHROME_QUERY).matches;
  const { inset, limit } = geometry;
  const cards = [...columns]
    .find((column) => column.dataset.lane === active)
    ?.querySelector<HTMLElement>(`[${CARD_SCROLL_ATTR}]`);
  const offset = pager && cards ? scrollerChromeOffset(cards, limit) : 0;
  writeMobileChromeOffset(offset, { collapsed: offset >= limit, animate });
  for (const column of columns) {
    const frame = column.querySelector<HTMLElement>(`[${BOARD_FRAME_ATTR}]`);
    const top = inset - offset;
    column.style.clipPath = pager ? `inset(${top}px 0 0 0 round ${FRAME_RADIUS})` : "";
    column.style.transition = settleTransition("clip-path", animate);
    if (frame) {
      frame.style.top = pager ? `${top}px` : "";
      frame.style.transition = settleTransition("top", animate);
    }
  }
}

/** Where the chrome rests, read from layout and set as the strip's pull-up. */
function measureBoardChrome(board: HTMLElement | null, strip: HTMLElement | null): BoardChromeGeometry {
  const tabs = board?.querySelector<HTMLElement>("[data-board-pager]");
  if (!strip) return FLAT;
  if (!window.matchMedia(MOBILE_CHROME_QUERY).matches || !tabs) {
    strip.style.removeProperty(BOARD_CHROME_INSET_VAR);
    strip.style.removeProperty(BOARD_CHROME_TRAVEL_VAR);
    return FLAT;
  }
  const portal = document.getElementById(SECONDARY_NAV_PORTAL_ID);
  const rootStyle = getComputedStyle(document.documentElement);
  // The tabs pin under the ops row while it shows, not under the nav itself (TASK-3752).
  const navBottom = (portal
    ? portal.getBoundingClientRect().top
    : parseFloat(rootStyle.getPropertyValue("--app-nav-height")) || 0)
    + (parseFloat(rootStyle.getPropertyValue("--ops-strip-offset")) || 0);
  // The strip's pull-up margin and the tabs' transform are this hook's own
  // doing; measure from where both would sit without them.
  const stripTop = strip.getBoundingClientRect().top - (parseFloat(getComputedStyle(strip).marginTop) || 0);
  const inset = Math.max(0, Math.round(stripTop - navBottom));
  const limit = Math.max(0, Math.min(inset, Math.round(restingTop(tabs) - navBottom)));
  strip.style.setProperty(BOARD_CHROME_INSET_VAR, `${inset}px`);
  strip.style.setProperty(BOARD_CHROME_TRAVEL_VAR, `${limit}px`);
  return { inset, limit };
}

export function useBoardChrome({
  board,
  strip,
  active,
  ready,
  layoutKey,
}: {
  board: RefObject<HTMLElement | null>;
  strip: RefObject<HTMLElement | null>;
  /** The active pager column's lane id: only its scroll moves the chrome. */
  active: string;
  ready: boolean;
  /** Changes when chrome appears or goes inside the board (the move error). */
  layoutKey: unknown;
}) {
  const geometry = useRef(FLAT);
  const activeRef = useRef(active);

  // The board drives the chrome offset while it is mounted, not page scrolling.
  useEffect(() => { if (ready) return claimMobileChrome(); }, [ready]);

  // Geometry follows the chrome's size (a wrapping toolbar, a filter row, the
  // fleet loading), the viewport and the breakpoint, never the scroll.
  useLayoutEffect(() => {
    if (!ready) return;
    const measure = () => {
      geometry.current = measureBoardChrome(board.current, strip.current);
      writeBoardChrome(strip.current, activeRef.current, geometry.current, false);
    };
    measure();
    const resize = new ResizeObserver(measure);
    for (const part of document.querySelectorAll(`[${MOBILE_CHROME_ATTR}]`)) resize.observe(part);
    if (board.current) resize.observe(board.current);
    const pager = window.matchMedia(MOBILE_CHROME_QUERY);
    pager.addEventListener("change", measure);
    window.addEventListener("resize", measure);
    return () => {
      resize.disconnect();
      pager.removeEventListener("change", measure);
      window.removeEventListener("resize", measure);
    };
  }, [ready, board, strip, layoutKey]);

  // A new column brings its own scroll position; ease the chrome to it.
  useEffect(() => {
    if (activeRef.current === active) return;
    activeRef.current = active;
    writeBoardChrome(strip.current, active, geometry.current, true);
  }, [active, strip]);

  /** Board scroll capture: the active column's card stack moves the chrome. */
  const onColumnScroll = (event: React.UIEvent<HTMLElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.hasAttribute(CARD_SCROLL_ATTR)) return;
    if (target.closest<HTMLElement>("[data-lane]")?.dataset.lane !== activeRef.current) return;
    writeBoardChrome(strip.current, activeRef.current, geometry.current, false);
  };

  return { onColumnScroll };
}
