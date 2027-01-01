// A live row of tiles that re-sorts while someone looks at it (TASK-4883).

import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject, type TouchEvent } from "react";

const SLIDE_MS = 300;
/** A row this long without a scroll event has come to rest. */
const SCROLL_REST_MS = 200;

/**
 * Whether someone is pointing at, touching or scrolling the row, so tiles don't
 * move from under them. Spread `watch` on the scrolling element. Touch events,
 * not pointer events, say when a finger lifts: a native pan cancels the pointer.
 */
export function useRowInUse() {
  const [hovered, setHovered] = useState(false);
  const [touched, setTouched] = useState(false);
  const [scrolling, setScrolling] = useState(false);
  const rest = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(rest.current), []);
  const onTouch = (event: TouchEvent) => setTouched(event.touches.length > 0);
  const watch = {
    onPointerEnter: (event: PointerEvent) => { if (event.pointerType !== "touch") setHovered(true); },
    onPointerLeave: (event: PointerEvent) => { if (event.pointerType !== "touch") setHovered(false); },
    onTouchStart: onTouch,
    onTouchEnd: onTouch,
    onTouchCancel: onTouch,
    onScroll: () => {
      setScrolling(true);
      clearTimeout(rest.current);
      rest.current = setTimeout(() => setScrolling(false), SCROLL_REST_MS);
    },
  };
  return { inUse: hovered || touched || scrolling, watch };
}

/** When the row's children change order, they slide to their new places. */
export function useRowSlide(row: RefObject<HTMLElement | null>) {
  const places = useRef(new Map<HTMLElement, number>());
  const slides = useRef(new Map<HTMLElement, Animation>());
  // Every commit: a tile can change place for reasons other than the order.
  useLayoutEffect(() => {
    const before = places.current;
    const tiles = [...(row.current?.children ?? [])] as HTMLElement[];
    places.current = new Map(tiles.map((tile) => [tile, tile.offsetLeft]));
    const stayed = tiles.filter((tile) => before.has(tile));
    const were = [...before.keys()].filter((tile) => places.current.has(tile));
    if (stayed.every((tile, i) => tile === were[i])) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Where each tile is drawn now, read before any slide changes: a slide may still be running.
    const moves = stayed.map((tile) => {
      const drawn = slides.current.has(tile) ? new DOMMatrixReadOnly(getComputedStyle(tile).transform).m41 : 0;
      return { tile, by: before.get(tile)! + drawn - places.current.get(tile)! };
    });
    for (const { tile, by } of moves) {
      slides.current.get(tile)?.cancel();
      slides.current.delete(tile);
      if (Math.abs(by) < 1) continue;
      // A tile moving up passes over the ones making room for it.
      const zIndex = by > 0 ? 1 : 0;
      const slide = tile.animate(
        [{ transform: `translateX(${by}px)`, zIndex }, { transform: "none", zIndex }],
        { duration: SLIDE_MS, easing: "ease-out" },
      );
      slides.current.set(tile, slide);
      slide.onfinish = () => { if (slides.current.get(tile) === slide) slides.current.delete(tile); };
    }
  });
}
