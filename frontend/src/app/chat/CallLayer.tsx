"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** TASK-2977: the call bar is the top layer of the app. The chat pane is its
 *  own stacking context (z-0), so a pane-local z-index can never beat portaled
 *  overlays (reasoning window, popovers, sheets). The bar's room is therefore
 *  measured from an in-pane anchor and rendered in a fixed layer on <body>. */
export const CALL_LAYER_Z = "z-[10300]";
/** `reserveBottom` (TASK-2995) keeps that many px at the room's bottom free,
 *  so the bar sits above the composer for the whole call. */
export function CallLayer({ bottomOffset, reserveBottom = 0, children }: { bottomOffset?: number; reserveBottom?: number; children: ReactNode }) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const el = anchorRef.current;
    if (!el) return;
    let raf = 0;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setRect((cur) => cur && cur.left === r.left && cur.top === r.top && cur.width === r.width && cur.height === r.height ? cur : { left: r.left, top: r.top, width: r.width, height: r.height });
    };
    const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(measure); };
    measure();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    ro?.observe(el);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    window.visualViewport?.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      window.visualViewport?.removeEventListener("resize", schedule);
    };
  }, []);
  return (
    <>
      {/* TASK-3080: the right inset clears the floating bot rail (w-11 plus its
          gutter), so call controls and the confirmation box never sit under it. */}
      <div ref={anchorRef} aria-hidden data-testid="call-layer-anchor" className="pointer-events-none invisible absolute left-3 right-16 top-3 bottom-2" />
      {/* Always mounted, so the bar's own observers find its room on the first commit. */}
      {createPortal(
        <div data-composer-offset={bottomOffset} data-testid="call-layer" className={`pointer-events-none fixed ${CALL_LAYER_Z}`} style={rect ? { ...rect, height: Math.max(0, rect.height - reserveBottom) } : { visibility: "hidden" }}>
          {children}
        </div>,
        document.body,
      )}
    </>
  );
}
