type WheelLike = Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "ctrlKey">;
type Scroller = { scrollLeft: number; scrollWidth: number; clientWidth: number };
type WheelTarget = Scroller & Pick<HTMLElement, "addEventListener" | "removeEventListener">;

const LINE_PX = 16;

/**
 * How far a wheel event should move a horizontal strip, or null to leave the
 * event to the browser. Only a mostly-vertical wheel (a mouse wheel) is
 * translated: trackpad sideways swipes already scroll natively, pinch-zoom
 * (ctrlKey) is left alone, and a strip that cannot move further in that
 * direction lets the page scroll instead of trapping the wheel.
 */
export function sidewaysWheelDelta(event: WheelLike, strip: Scroller): number | null {
  if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return null;
  const max = strip.scrollWidth - strip.clientWidth;
  if (max <= 0) return null;
  const unit = event.deltaMode === 1 ? LINE_PX : event.deltaMode === 2 ? strip.clientWidth : 1;
  const delta = event.deltaY * unit;
  if ((delta < 0 && strip.scrollLeft <= 0) || (delta > 0 && strip.scrollLeft >= max - 1)) return null;
  return delta;
}

/**
 * Lets a mouse wheel scroll an overflowing horizontal strip sideways; returns
 * the detach function. Call it from a callback ref so the listener follows
 * the actual node as it mounts, unmounts and is replaced.
 */
export function attachWheelScrollsSideways(strip: WheelTarget): () => void {
  const onWheel = (event: WheelEvent) => {
    const delta = sidewaysWheelDelta(event, strip);
    if (delta === null) return;
    // Native listener: React's onWheel is passive, so it cannot stop the page scrolling.
    event.preventDefault();
    strip.scrollLeft += delta;
  };
  strip.addEventListener("wheel", onWheel as EventListener, { passive: false });
  return () => strip.removeEventListener("wheel", onWheel as EventListener);
}

/** React 19 callback ref: `<div ref={wheelScrollsSidewaysRef}>` on an overflow-x strip. */
export function wheelScrollsSidewaysRef(node: HTMLElement | null): (() => void) | undefined {
  return node ? attachWheelScrollsSideways(node) : undefined;
}
