import { useEffect, useRef, type RefObject } from "react";
import type { Virtualizer } from "@tanstack/react-virtual";
import { rowLanding } from "./rowLanding";

/**
 * Deep-link landing — scroll the anchor row into view once it lands, then
 * leave it alone. Guarded by a ref that is set only when the anchor has
 * actually LANDED (not merely when the loop starts), so:
 *   - user scrolling after landing doesn't get yanked back while the anchor
 *     stays in the URL, but
 *   - a `messages` change mid-flight (the around-window load, a tool-activity
 *     merge, a background sync) that re-runs this effect and cancels the
 *     in-progress settle loop RESTARTS it instead of abandoning the anchor
 *     wherever the coarse scroll left it. Marking "landed" at start (the old
 *     behavior) stranded cross-bot deep links ~1000px off whenever the window
 *     load and the settle loop raced.
 *
 * Landing target depends on the anchor's height:
 *   - Rows that FIT the viewport are centered, so the user sees the
 *     surrounding conversation at a glance.
 *   - Rows TALLER than the viewport (multi-thousand-pixel assistant
 *     responses) can't be centered without pushing their start — and the
 *     whole highlight ring — off both edges of the viewport, so the jumped-to
 *     message ends up looking un-highlighted / un-isolated (you land in the
 *     middle of a wall of text). Those are TOP-aligned instead, so the start
 *     of the message and the ring's top edge are visible.
 *
 * The final landing is applied as a DIRECT scrollTop correction measured from
 * the row's real DOM rect rather than trusting `virtualizer.scrollToIndex`'s
 * math. scrollToIndex derives its target from the virtualizer's height cache,
 * which for a fresh window (esp. a cross-bot deep link, where none of the 30
 * rows above the anchor are measured yet) is still all estimates — so its
 * "center" can land the anchor ~1000px off and never converge. Measuring the
 * rendered rect is exact regardless of how settled the estimates are. The
 * scroll controller is SUSPENDED during the landing (useChatHistory keys it to
 * anchorLandingId), so these scrollTop writes aren't fought.
 *
 * `messages` is only the restart signal: a new array re-runs the landing.
 */
export function useAnchorLanding(
  anchorMessageId: string | null | undefined,
  targetIndex: number,
  messages: readonly unknown[],
  scrollContainerRef: RefObject<HTMLDivElement | null>,
  virtualizer: Pick<Virtualizer<HTMLDivElement, Element>, "scrollToIndex">,
  onAnchorReady?: () => void,
) {
  const landedAnchorRef = useRef<string | null>(null);
  useEffect(() => {
    if (!anchorMessageId) {
      landedAnchorRef.current = null;
      return;
    }
    if (landedAnchorRef.current === anchorMessageId) return;
    if (targetIndex < 0) return;

    // Mark the anchor as landed and drop the curtain. Called only from the two
    // terminal states (settled-in-view, or the attempt-cap safety) — never on a
    // cancellation, so a restart owns re-landing rather than the abandoned run.
    const markLanded = () => {
      landedAnchorRef.current = anchorMessageId;
      onAnchorReady?.();
    };

    // Probe the anchor's real rendered position. Returns the signed scrollTop
    // delta that would land it (positive ⇒ scroll down), whether it's already
    // landed within tolerance, and its measured height (so the caller can wait
    // for measureElement to settle before signaling ready — otherwise we'd
    // declare success while the row is still at its 120px estimate and then
    // watch the layout jolt as the real height fills in).
    const probeAnchorAlignment = (): { aligned: boolean; delta: number; height: number } | null => {
      const el = scrollContainerRef.current;
      if (!el) return null;
      const row = el.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(anchorMessageId)}"]`);
      if (!row) return null;
      const { tall, delta, height } = rowLanding(el, row);
      // 200px tolerance so a partial off-center is forgiven — exact pixel
      // landing isn't necessary for "I've arrived."
      const tolerance = tall ? 8 : Math.max(200, height * 0.25);
      return { aligned: Math.abs(delta) <= tolerance, delta, height };
    };

    let cancelled = false;
    let attempts = 0;
    let lastHeight = -1;
    let stableFrames = 0;
    // 2 consecutive matching frames is enough — height stops oscillating
    // once measureElement reports the same value twice. Bumping higher
    // delays the curtain drop without buying meaningful stability.
    const STABILITY_FRAMES = 2;
    const settle = () => {
      // Cancelled by a restart (anchor change / messages churn): stand down
      // silently and let the fresh run land it — do NOT mark landed here.
      if (cancelled) return;
      if (attempts >= 24) {
        // Safety: land anyway after enough attempts so the curtain can't trap
        // a slow / broken layout indefinitely.
        markLanded();
        return;
      }
      attempts += 1;
      const el = scrollContainerRef.current;
      const probe = probeAnchorAlignment();
      if (!probe) {
        // Anchor not in the DOM yet — it's virtualized off-screen. Use the
        // virtualizer to bring it into the render window; once it mounts we
        // switch to the exact rect-measured correction below.
        virtualizer.scrollToIndex(targetIndex, { align: "center" });
        requestAnimationFrame(() => {
          if (!cancelled) setTimeout(settle, 80);
        });
        return;
      }
      // Exact, estimate-independent landing.
      if (el && Math.abs(probe.delta) > 1) {
        el.scrollTop += probe.delta;
      }
      requestAnimationFrame(() => {
        if (cancelled) return;
        const after = probeAnchorAlignment();
        if (!after) {
          setTimeout(settle, 80);
          return;
        }
        // Compare rounded heights — sub-pixel float jitter from
        // getBoundingClientRect would otherwise reset the stability count
        // on every frame even when the row is settled.
        const rounded = Math.round(after.height);
        if (rounded === lastHeight) {
          stableFrames += 1;
        } else {
          stableFrames = 0;
          lastHeight = rounded;
        }
        // Declare ready only when the row is landed AND its measured height has
        // held still for a few consecutive frames (the measureElement /
        // markdown / code-highlight cascade has settled).
        if (after.aligned && stableFrames >= STABILITY_FRAMES) {
          markLanded();
          return;
        }
        setTimeout(settle, 80);
      });
    };
    requestAnimationFrame(settle);

    return () => {
      cancelled = true;
    };
  }, [anchorMessageId, targetIndex, messages, virtualizer, scrollContainerRef, onAnchorReady]);
}
