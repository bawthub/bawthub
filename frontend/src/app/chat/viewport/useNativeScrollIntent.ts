import { useEffect, type MutableRefObject, type RefObject } from "react";

export interface NativeScrollIntentRefs {
  gestureUntilRef: MutableRefObject<number>;
  gestureDirectionRef: MutableRefObject<number>;
  lastTouchYRef: MutableRefObject<number | null>;
  touchActiveRef: MutableRefObject<boolean>;
  touchMovedRef: MutableRefObject<boolean>;
  scrollbarDragRef: MutableRefObject<boolean>;
}

/** Gesture state that wheel/key/touchmove handlers can't express on their own.
 *
 * Touch lifecycle: touchmove is wired via MessageList's onTouchMoveCapture →
 * noteUserScrollIntent; these listeners add finger-down state, so drags count
 * as intent from the first scroll event, and the momentum window on drag
 * release, covering iOS/Android coasting scroll events with no touch events.
 * Taps (no touchmove) grant NO intent, so tapping the composer can't lock the
 * transcript when the keyboard resize fires layout scroll events later.
 *
 * Scrollbar (TASK-2687): native scrollbar drags dispatch no wheel/key/touch
 * events. A mouse/pen press within the container's right-edge scrollbar gutter
 * is the scrollbar; it counts as intent until release, then for
 * one more gesture window so the settling scroll events still count. */
export function useNativeScrollIntent(
  scrollContainerRef: RefObject<HTMLElement | null>,
  refs: NativeScrollIntentRefs,
  gestureWindowMs: number,
  momentumWindowMs: number,
): void {
  const { gestureUntilRef, gestureDirectionRef, lastTouchYRef, touchActiveRef, touchMovedRef, scrollbarDragRef } = refs;
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const extend = (ms: number) => {
      gestureUntilRef.current = Math.max(gestureUntilRef.current, Date.now() + ms);
    };
    const onTouchStart = (event: TouchEvent) => {
      touchActiveRef.current = true;
      touchMovedRef.current = false;
      gestureDirectionRef.current = 0;
      lastTouchYRef.current = event.touches[0]?.clientY ?? null;
    };
    const onTouchEnd = () => {
      touchActiveRef.current = false;
      lastTouchYRef.current = null;
      if (touchMovedRef.current) {
        touchMovedRef.current = false;
        extend(momentumWindowMs);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      // Classic scrollbars sit outside clientWidth; an overlay scrollbar
      // (macOS) is drawn over content, so its press can target a child. Use
      // the pointer's position against the container's right edge instead.
      if (event.pointerType === "touch") return;
      if (event.clientX >= el.getBoundingClientRect().right - 16) scrollbarDragRef.current = true;
    };
    const onPointerUp = () => {
      if (!scrollbarDragRef.current) return;
      scrollbarDragRef.current = false;
      extend(gestureWindowMs);
    };
    // A dropped pointerup must not leave the drag held until the next click.
    const onPointerMove = (event: PointerEvent) => {
      if (event.buttons === 0) onPointerUp();
    };
    const opts = { passive: true, capture: true } as const;
    el.addEventListener("touchstart", onTouchStart, opts);
    el.addEventListener("touchend", onTouchEnd, opts);
    el.addEventListener("touchcancel", onTouchEnd, opts);
    el.addEventListener("pointerdown", onPointerDown, opts);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerUp, true);
    window.addEventListener("pointermove", onPointerMove, { passive: true, capture: true });
    return () => {
      el.removeEventListener("touchstart", onTouchStart, true);
      el.removeEventListener("touchend", onTouchEnd, true);
      el.removeEventListener("touchcancel", onTouchEnd, true);
      el.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      window.removeEventListener("pointermove", onPointerMove, true);
    };
  }, [scrollContainerRef, gestureUntilRef, gestureDirectionRef, lastTouchYRef, touchActiveRef, touchMovedRef, scrollbarDragRef, gestureWindowMs, momentumWindowMs]);
}
