import { useEffect } from "react";

/**
 * Active-stream bottom pin. While a turn is streaming, the in-flight bubble
 * grows inside an absolutely-positioned virtual row; the row overflows the
 * same frame (scrollHeight jumps) but the virtualizer's measureElement RO —
 * and therefore getTotalSize(), the scroll-lock RO, and MessageList's
 * getTotalSize-keyed layout effect — all lag one frame. That gap is the
 * per-chunk "stall then jump" while following (measured via a per-frame
 * scrollTop capture). A single rAF loop that pins straight to scrollHeight
 * closes it: scrollHeight is current at the overflow frame, so following stays
 * glued to the bottom with no lag. pinIfFollowing no-ops when locked or during
 * a user gesture, so it never blocks scrolling up to read. Runs ONLY while
 * a turn is live, so there's no idle rAF churn.
 */
export function useStreamingBottomPin(turnActive: boolean, pinIfFollowing: () => void): void {
  useEffect(() => {
    if (!turnActive) return;
    let raf = 0;
    const loop = () => {
      pinIfFollowing();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [turnActive, pinIfFollowing]);
}
