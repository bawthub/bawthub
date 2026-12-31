"use client";

import React, { useEffect, useLayoutEffect, useRef } from "react";

/**
 * StreamingHeightLock — absorb transient height drops from streaming markdown
 * re-parses without creating persistent whitespace gaps.
 *
 * TASK-282 background: streaming markdown re-parses partial syntax every token
 * batch. An unclosed ``` fence or a half-built table renders tall, then snaps to
 * a compact rendered block (height DROPS), then grows again as more text
 * arrives. Those transient downward blips are exactly what the locked scroll
 * controller chases.
 *
 * Two mechanisms prevent the gap from accumulating into a visible chasm:
 *
 *   1. **Hard cap (MAX_GAP_PX):** the floor is never allowed more than this
 *      many pixels above the actual content height. Larger spikes are clamped
 *      immediately.
 *
 *   2. **Settle timer (SETTLE_MS):** when content stays below the floor for
 *      longer than the markdown oscillation window, the floor snaps down.
 *
 * Critical implementation details (each learned from a bug):
 *
 *   - The ResizeObserver watches the CHILD element, not the wrapper — when the
 *     child shrinks below minHeight, the wrapper doesn't resize (minHeight holds
 *     it), so observing the wrapper misses the shrink entirely. The RO never
 *     fires, the settle timer never starts, and the gap persists until something
 *     else forces an update. This was the "scrolling fixes it" symptom — scroll
 *     events triggered re-renders that indirectly resolved stale geometry.
 *
 *   - Content height is read from `child.offsetHeight`, not `el.scrollHeight` —
 *     scrollHeight on the wrapper is inflated by our own minHeight, making it
 *     impossible to detect gaps (scrollHeight returns minHeight, which equals
 *     maxRef, so the settle thinks "no gap" and does nothing).
 *
 *   - Growth does NOT cancel a pending settle — during active streaming, each
 *     markdown oscillation spike ratchets a new high-water mark (the baseline
 *     grows between spikes), so cancelling on growth prevented the timer from
 *     ever firing.
 */

/** Max allowed gap between actual content height and the locked floor. */
const MAX_GAP_PX = 200;

/** How long content must stay below the high-water mark before the floor snaps
 *  down. Must exceed the InFlightBubble markdown throttle (150ms). */
const SETTLE_MS = 300;

const RELEASE_EVENT = "streaming-height-release";

/** Give back height that folded away above the visible area (TASK-3962). The
 *  floor is for parse flicker: holding a real fold would leave the gap at the
 *  bottom and throw the visible lines up until it settled. All of it by default. */
export function releaseStreamingHeight(el: Element, amount = Infinity): void {
  el.closest("[data-streaming-height-lock]")?.dispatchEvent(new CustomEvent<number>(RELEASE_EVENT, { detail: amount }));
}

export function StreamingHeightLock({
  active,
  children,
  onContentHeight,
  resetKey,
}: {
  active: boolean;
  /** Reset the floor for a deliberate reply-text fold, not a transient parse. */
  resetKey?: boolean;
  children: React.ReactNode;
  /**
   * Reports the child's TRUE content height (`child.offsetHeight`) on every
   * measure — floor-independent, so it never includes the inflated minHeight
   * high-water mark. MessageList uses the last reported value to seed the
   * virtualizer estimate for the just-committed assistant row, killing the
   * estimate→measure snap that iOS Safari surfaces as a turn-end scroll shift.
   */
  onContentHeight?: (h: number) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const maxRef = useRef(0);
  const settleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Held in a ref so reporting doesn't force the height-lock effect to re-run
  // (re-running resets the high-water mark and would drop the floor mid-stream).
  const onContentHeightRef = useRef(onContentHeight);
  useLayoutEffect(() => { onContentHeightRef.current = onContentHeight; }, [onContentHeight]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!active) {
      maxRef.current = 0;
      el.style.minHeight = "";
      if (settleRef.current) {
        clearTimeout(settleRef.current);
        settleRef.current = null;
      }
      return;
    }

    // The child element is the natural content whose height we track.
    // Reading el.scrollHeight would return max(minHeight, contentHeight),
    // making gap detection impossible when minHeight > contentHeight.
    const child = el.firstElementChild as HTMLElement | null;

    const apply = () => {
      const h = child ? child.offsetHeight : el.scrollHeight;
      // Report the true content height (never the inflated floor) so the parent
      // can seed the committed row's estimate with the real streamed height.
      if (h > 0) onContentHeightRef.current?.(h);
      if (h >= maxRef.current) {
        // Content grew (or held) — update the high-water mark.
        // Does NOT cancel a pending settle (see header comment).
        maxRef.current = h;
        el.style.minHeight = `${h}px`;
      } else {
        // Content below the high-water mark — a gap exists.
        const gap = maxRef.current - h;

        // Hard cap: immediately clamp excessive gaps.
        if (gap > MAX_GAP_PX) {
          maxRef.current = h + MAX_GAP_PX;
          el.style.minHeight = `${maxRef.current}px`;
        }

        // Settle timer to collapse the remaining gap.
        if (!settleRef.current) {
          settleRef.current = setTimeout(() => {
            settleRef.current = null;
            const currentH = child ? child.offsetHeight : el.scrollHeight;
            if (currentH < maxRef.current) {
              maxRef.current = currentH;
              el.style.minHeight = `${currentH}px`;
            }
          }, SETTLE_MS);
        }
      }
    };

    const release = (event: Event) => {
      const h = child ? child.offsetHeight : el.scrollHeight;
      maxRef.current = Math.max(h, maxRef.current - (event as CustomEvent<number>).detail);
      el.style.minHeight = `${maxRef.current}px`;
    };
    el.addEventListener(RELEASE_EVENT, release);

    apply();
    let resizeFrame: number | null = null;
    const ro = new ResizeObserver(() => {
      // The floor also changes ancestors watched by the scroll controller.
      // Write it before the next layout pass, not inside observer delivery;
      // otherwise even subpixel rounding can invalidate an earlier ancestor.
      if (resizeFrame !== null) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = null;
        apply();
      });
    });
    // Observe the CHILD, not the wrapper. When the child shrinks below
    // minHeight, the wrapper's size doesn't change (minHeight holds it),
    // so observing only the wrapper would miss the shrink and leave the
    // gap undetected — the "scrolling fixes it" bug.
    if (child) ro.observe(child);
    // The rendered flow-root child is stable, including when children is empty.
    // Do not also observe el: apply writes its minHeight. Rounded offsetHeight
    // can grow that wrapper by a fraction of a pixel during observer delivery,
    // producing a ResizeObserver loop warning even though the child is stable.
    return () => {
      ro.disconnect();
      el.removeEventListener(RELEASE_EVENT, release);
      if (resizeFrame !== null) cancelAnimationFrame(resizeFrame);
      el.style.minHeight = "";
      maxRef.current = 0;
      if (settleRef.current) {
        clearTimeout(settleRef.current);
        settleRef.current = null;
      }
    };
  }, [active, resetKey]);

  // One stable natural-size child: banners may appear/disappear before the
  // answer, but must never become the observer's sole measurement target.
  return <div ref={ref} data-streaming-height-lock><div style={{ display: "flow-root" }}>{children}</div></div>;
}
