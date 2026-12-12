/**
 * TASK-3047: which chats have their composer on screen right now. The call's
 * follower card shows only while the call's chat composer is not, so the rule
 * follows what is visible (split panes, a scrolled-away or hidden pane), not
 * the route. Each composer reports itself through an IntersectionObserver;
 * the card reads the set and the elements (to sit above whichever composer is
 * under it). Events only: no polling.
 */
import { useEffect, type RefObject } from "react";
import { create } from "zustand";
import { openModalOverlays, subscribeModalOverlays } from "@/lib/ui/overlayStack";

/** Mounted composer elements and the bot each belongs to. */
const composers = new Map<HTMLElement, string>();

/** One entry per composer currently intersecting the viewport (a bot may appear twice). */
export const useComposerPresence = create<{ visible: HTMLElement[]; covered: boolean }>(() => ({ visible: [], covered: openModalOverlays() > 0 }));

// A dialog portaled over the page leaves the composer "intersecting" for the
// IntersectionObserver, so an open covering overlay (ViewportOverlay) counts as
// the composer being off screen. Subscribed once; updates on open/close only.
subscribeModalOverlays(() => {
  const covered = openModalOverlays() > 0;
  if (covered !== useComposerPresence.getState().covered) useComposerPresence.setState({ covered });
});

function setVisible(el: HTMLElement, on: boolean) {
  useComposerPresence.setState((s) => {
    const has = s.visible.includes(el);
    if (has === on) return s;
    return { visible: on ? [...s.visible, el] : s.visible.filter((v) => v !== el) };
  });
}

/** Is a composer of `bot` on screen (and not under an open dialog)? */
export function composerOnScreen(visible: HTMLElement[], bot: string | null | undefined, covered = false): boolean {
  return !!bot && !covered && visible.some((el) => composers.get(el) === bot);
}

/** Composer elements on screen, for the card's clearance above them. */
export function visibleComposerElements(): HTMLElement[] {
  return useComposerPresence.getState().visible;
}

/** Registers `ref`'s element as `bot`'s composer while mounted. */
export function useComposerPresenceReport(bot: string | null | undefined, ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = ref.current;
    if (!el || !bot) return;
    composers.set(el, bot);
    if (typeof IntersectionObserver !== "function") {
      setVisible(el, true);
    } else {
      const io = new IntersectionObserver((entries) => {
        const e = entries[entries.length - 1];
        if (e) setVisible(el, e.isIntersecting && e.intersectionRatio > 0);
      }, { threshold: [0, 0.5] });
      io.observe(el);
      return () => {
        io.disconnect();
        composers.delete(el);
        setVisible(el, false);
      };
    }
    return () => {
      composers.delete(el);
      setVisible(el, false);
    };
  }, [bot, ref]);
}
