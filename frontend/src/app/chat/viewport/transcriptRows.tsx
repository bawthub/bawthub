"use client";

import React, { useLayoutEffect } from "react";

/**
 * Where one virtual row sits. Placed with `top`, not a transform: the browser
 * leaves transforms out when it places a sticky element, so an opened card's
 * header would stick that far down the screen (TASK-4483). `isolate` keeps each
 * row the stacking context the transform used to make it.
 */
export const virtualRowStyle = (start: number): React.CSSProperties =>
  ({ position: "absolute", top: start, left: 0, width: "100%", isolation: "isolate" });

/**
 * As tall as the bars floating over the top of the transcript (globals.css). It
 * sits outside the rows, where those live values are reset (.chat-transcript-rows).
 */
export const TranscriptTopBars = () => (
  <div
    aria-hidden="true"
    data-transcript-top-bars=""
    className="pointer-events-none invisible absolute left-0 top-0 w-0"
  />
);

/** What floats in a corner of the chat rather than across it: a pane's round
 *  buttons, the tabs a folded menu leaves, search and bell, the small bot strip. */
const CORNER_CONTROLS =
  "[data-pane-corner-control], [data-nav-reopen-tab], [data-app-header-controls], html[data-bot-strip] [data-app-bot-rail]";
const CORNER_GAP_PX = 4;

/**
 * Where a header stuck under `bars` goes, and the room its two ends leave for
 * corner controls in its way. One that would take over a third of the header
 * is a bar to it, so the header goes below.
 */
function placeAmongCorners(card: DOMRect, headHeight: number, viewTop: number, bars: number) {
  let top = bars;
  const small: DOMRect[] = [];
  for (const el of document.querySelectorAll(CORNER_CONTROLS)) {
    const box = el.getBoundingClientRect();
    const across = Math.min(box.right, card.right) - Math.max(box.left, card.left);
    if (across <= 0 || !box.height) continue;
    if (across <= card.width / 3) small.push(box);
    else if (box.top < viewTop + top + headHeight) top = Math.max(top, Math.ceil(box.bottom - viewTop));
  }
  let left = 0, right = 0;
  for (const box of small) {
    if (box.bottom <= viewTop + top || box.top >= viewTop + top + headHeight) continue;
    if (box.left + box.right < card.left + card.right) left = Math.max(left, box.right - card.left + CORNER_GAP_PX);
    else right = Math.max(right, card.right - box.left + CORNER_GAP_PX);
  }
  return { top, left, right };
}

/**
 * Keeps an opened card's sticky header just below those bars as they come and
 * go. While it is stuck there, its ends also make way for corner controls.
 */
export function useHeadBelowTopBars(cardRef: React.RefObject<HTMLElement | null>, enabled: boolean) {
  useLayoutEffect(() => {
    const card = cardRef.current;
    const head = card?.querySelector<HTMLElement>(":scope > .tool-card-head");
    const bars = card?.closest("[data-chat-natural-content]")?.parentElement
      ?.querySelector<HTMLElement>(":scope > [data-transcript-top-bars]");
    const scroller = bars?.closest<HTMLElement>(".chat-transcript");
    if (!enabled || !card || !head || !bars || !scroller) return;
    let top = -1, stuck = false;
    let atTop: IntersectionObserver | undefined;
    const place = () => {
      const at = placeAmongCorners(card.getBoundingClientRect(), head.offsetHeight, scroller.getBoundingClientRect().top, bars.offsetHeight);
      head.toggleAttribute("data-stuck", stuck);
      head.style.paddingLeft = stuck && at.left ? `${at.left}px` : "";
      head.style.paddingRight = stuck && at.right ? `${at.right}px` : "";
      if (at.top === top) return;
      top = at.top;
      // Sticky already stays clear of the scroller's own 0.5rem padding.
      head.style.top = `calc(${top}px - 0.5rem)`;
      // Stuck, the header's first pixel is above this line; it crosses as it sticks.
      atTop?.disconnect();
      atTop = new IntersectionObserver(([entry]) => {
        const now = !!entry.rootBounds && entry.boundingClientRect.top < entry.rootBounds.top;
        if (now !== stuck) { stuck = now; place(); }
      }, { root: scroller, rootMargin: `${-(top + 1)}px 0px 0px 0px`, threshold: 1 });
      atTop.observe(head);
    };
    // The menus slide in and out, so what they leave free is known once they stop.
    const slid = (event: TransitionEvent) => {
      if (event.target instanceof Element && event.target.matches("[data-typing-fold]")) place();
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(bars);
    observer.observe(card);
    document.addEventListener("transitionend", slid);
    return () => {
      observer.disconnect();
      atTop?.disconnect();
      document.removeEventListener("transitionend", slid);
      head.removeAttribute("data-stuck");
      head.style.top = head.style.paddingLeft = head.style.paddingRight = "";
    };
  }, [cardRef, enabled]);
}
