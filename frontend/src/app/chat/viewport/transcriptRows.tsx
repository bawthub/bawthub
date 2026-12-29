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

/** Keeps an opened card's sticky header just below those bars as they come and go. */
export function useHeadBelowTopBars(cardRef: React.RefObject<HTMLElement | null>, enabled: boolean) {
  useLayoutEffect(() => {
    const card = cardRef.current;
    const head = card?.querySelector<HTMLElement>(":scope > .tool-card-head");
    const bars = card?.closest("[data-chat-natural-content]")?.parentElement
      ?.querySelector<HTMLElement>(":scope > [data-transcript-top-bars]");
    if (!enabled || !head || !bars) return;
    // Sticky already stays clear of the scroller's own 0.5rem padding.
    const place = () => { head.style.top = `calc(${bars.offsetHeight}px - 0.5rem)`; };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(bars);
    return () => { observer.disconnect(); head.style.top = ""; };
  }, [cardRef, enabled]);
}
