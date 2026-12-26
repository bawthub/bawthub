/**
 * Two-finger pinch zoom for the Playground viewer (TASK-3106). The phone app's
 * WebView has page zoom off, so the viewer zooms its own content: the content
 * box is laid out at the scroller's size and scaled with CSS `zoom`, which
 * grows its scroll area, so one finger pans by ordinary scrolling. The point
 * between the fingers stays under them. The rest of the app is untouched.
 */
import { useEffect, useRef, useState, type RefObject } from "react";

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;

/**
 * Whether the zoom box takes the viewer's full height. Documents and text flow
 * to their natural height and scroll; every other body (web pages, images,
 * media, loader, error) sizes itself with `h-full`, which needs a sized parent
 * or an iframe falls back to its 150 px default.
 */
export function fillsViewer(kind: string): boolean {
  return kind !== "markdown" && kind !== "text";
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return MIN_ZOOM;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** Zoom for a pinch that started at `startZoom` with the fingers `startDistance` apart. */
export function pinchZoom(startZoom: number, startDistance: number, distance: number): number {
  if (startDistance <= 0) return clampZoom(startZoom);
  return clampZoom(startZoom * (distance / startDistance));
}

/**
 * Scroll offset that keeps a content point under the fingers. `anchor` is the
 * point in unzoomed content pixels; `focus` is where the fingers are now,
 * relative to the scroller's top-left corner.
 */
export function scrollToKeep(anchor: number, zoom: number, focus: number): number {
  return Math.max(0, anchor * zoom - focus);
}

type Pinch = { distance: number; zoom: number; anchorX: number; anchorY: number };

/** Room the viewer keeps above the content for its bars; it doesn't zoom. */
const roomAbove = (outer: HTMLElement) => parseFloat(getComputedStyle(outer).paddingTop) || 0;

function fingers(event: TouchEvent, outer: HTMLElement) {
  const box = outer.getBoundingClientRect();
  const [a, b] = [event.touches[0]!, event.touches[1]!];
  return {
    distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
    x: (a.clientX + b.clientX) / 2 - box.left,
    y: (a.clientY + b.clientY) / 2 - box.top - roomAbove(outer),
  };
}

function applyZoom(outer: HTMLElement, box: HTMLElement, next: number, fill: boolean) {
  if (next === MIN_ZOOM) {
    box.style.removeProperty("zoom");
    box.style.removeProperty("width");
    box.style.removeProperty("height");
    return;
  }
  // A fixed size in CSS pixels is multiplied by `zoom`, so the content keeps
  // its layout and simply gets bigger. Set it only at the start of a zoom so
  // the base size is the unzoomed one.
  if (!box.style.width) {
    box.style.width = `${outer.clientWidth}px`;
    if (fill) box.style.height = `${outer.clientHeight - roomAbove(outer)}px`;
  }
  box.style.zoom = String(next);
}

/**
 * Attach pinch zoom to `scroller`, scaling `content` (its first child, at its
 * top-left, below any top padding). `fill` keeps the content the scroller's height too, for a single
 * centered image. Returns the settled zoom and a reset.
 */
export function usePinchZoom(
  scroller: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
  { enabled, fill }: { enabled: boolean; fill: boolean },
) {
  const [zoom, setZoom] = useState(MIN_ZOOM);
  const current = useRef(MIN_ZOOM);

  const reset = () => {
    current.current = MIN_ZOOM;
    if (scroller.current && content.current) applyZoom(scroller.current, content.current, MIN_ZOOM, fill);
    setZoom(MIN_ZOOM);
  };

  useEffect(() => {
    const outer = scroller.current;
    const box = content.current;
    if (!enabled || !outer || !box) return;
    const apply = (next: number) => {
      current.current = next;
      applyZoom(outer, box, next, fill);
    };
    let pinch: Pinch | null = null;
    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      const f = fingers(event, outer);
      const z = current.current;
      pinch = { distance: f.distance, zoom: z, anchorX: (outer.scrollLeft + f.x) / z, anchorY: (outer.scrollTop + f.y) / z };
    };
    const onMove = (event: TouchEvent) => {
      if (!pinch || event.touches.length !== 2) return;
      event.preventDefault();
      const f = fingers(event, outer);
      const next = pinchZoom(pinch.zoom, pinch.distance, f.distance);
      apply(next);
      outer.scrollLeft = scrollToKeep(pinch.anchorX, next, f.x);
      outer.scrollTop = scrollToKeep(pinch.anchorY, next, f.y);
    };
    const onEnd = (event: TouchEvent) => {
      if (!pinch || event.touches.length >= 2) return;
      pinch = null;
      // Close enough to normal snaps back, so the page reflows to fit again.
      if (current.current < 1.05) apply(MIN_ZOOM);
      setZoom(current.current);
    };
    outer.addEventListener("touchstart", onStart, { passive: true });
    outer.addEventListener("touchmove", onMove, { passive: false });
    outer.addEventListener("touchend", onEnd, { passive: true });
    outer.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      outer.removeEventListener("touchstart", onStart);
      outer.removeEventListener("touchmove", onMove);
      outer.removeEventListener("touchend", onEnd);
      outer.removeEventListener("touchcancel", onEnd);
    };
  }, [enabled, scroller, content, fill]);

  return { zoom, reset };
}
