/**
 * Gives the Playground viewer's description its room back while the reader is
 * scrolled down (TASK-3916), and returns it at the top.
 *
 * Hiding makes the content area taller from its top edge, so the content is
 * scrolled back by the same amount in the same frame and stays where it was on
 * screen. A web page scrolls inside its sandboxed frame, so the frame is asked
 * first and corrects itself when it is resized (withScrollBridge).
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { ROOM_MESSAGE, ROOM_READY, SCROLL_MESSAGE } from "./api";

/**
 * Hide only once scrolled past the description's own height: after the
 * correction the reader is still below the top, so it can't flip straight
 * back, and a page that barely scrolls keeps its description.
 */
export function hidesDescription(hidden: boolean, y: number, height: number): boolean {
  return hidden ? y >= 1 : y > height + 8;
}

export function useDescriptionRoom(scroller: RefObject<HTMLElement | null>, description: RefObject<HTMLElement | null>) {
  const [hidden, setHidden] = useState(false);
  const current = useRef(false);
  const change = useCallback((next: boolean) => {
    current.current = next;
    setHidden(next);
  }, []);

  useEffect(() => {
    const outer = scroller.current;
    if (!outer) return;
    const wanted = (y: number) => hidesDescription(current.current, y, description.current?.offsetHeight ?? 0);
    /** Apply now; returns how much taller the content area became. */
    const apply = (next: boolean) => {
      const before = outer.clientHeight;
      flushSync(() => change(next));
      const grew = outer.clientHeight - before;
      if (!next && grew < 0 && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        // The content slides down off the returning description instead of jumping.
        const backgroundColor = "rgb(2 6 23)";
        outer.animate([{ transform: `translateY(${grew}px)`, backgroundColor }, { transform: "none", backgroundColor }],
          { duration: 180, easing: "ease-out" });
      }
      return grew;
    };
    const onScroll = () => {
      const y = outer.scrollTop;
      const next = wanted(y);
      if (next === current.current) return;
      const grew = apply(next);
      if (next) outer.scrollTop = y - grew;
    };
    const onMessage = (event: MessageEvent) => {
      const frame = outer.querySelector("iframe")?.contentWindow;
      if (!frame || event.source !== frame) return;
      const data = event.data as { type?: unknown; y?: unknown; inner?: unknown } | null;
      if (data?.type === ROOM_READY) {
        if (!current.current) apply(true);
      } else if (data?.type === SCROLL_MESSAGE && typeof data.y === "number") {
        const next = wanted(data.y + (typeof data.inner === "number" ? data.inner : 0));
        if (next === current.current) return;
        if (next) frame.postMessage({ type: ROOM_MESSAGE }, "*");
        else apply(false);
      }
    };
    outer.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("message", onMessage);
    return () => {
      outer.removeEventListener("scroll", onScroll);
      window.removeEventListener("message", onMessage);
    };
  }, [scroller, description, change]);

  /** Bring it back for content that opens at its top. */
  const show = useCallback(() => change(false), [change]);
  return { hidden, show };
}
