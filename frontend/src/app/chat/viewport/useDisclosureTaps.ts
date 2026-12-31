import { useEffect, type MutableRefObject, type RefObject } from "react";
import { awaitsRowMeasure, forgetFollowRoomTool, hasContentFloor, type FollowRoomHold } from "./contentFloor";
import { isRestingAtFollowedEnd } from "./followedEnd";
import { tapAtLatest, undoesOpening, type OpenedToolCard } from "./openedToolCard";

export type Refolded = { kind: "queued" | "tool" | "undone"; element: HTMLElement } | null;

/** Once the fold has settled: follow again if that left the reader at the end. */
export function settleRefold(refolded: Refolded, container: HTMLElement): "wait" | "follow" | "stay" {
  if (!refolded) return "stay";
  // The end isn't known until the folded row is measured; that correction asks.
  if (awaitsRowMeasure(refolded.element)) return "wait";
  // Room held under a closed tool card keeps its header where it was clicked;
  // following would drop it, and the page with it (TASK-4483).
  if (refolded.kind === "tool" && hasContentFloor(container)) return "stay";
  return isRestingAtFollowedEnd(container) ? "follow" : "stay";
}

interface DisclosureOwner {
  followHoldRef: MutableRefObject<FollowRoomHold | null>;
  gestureUntilRef: MutableRefObject<number>;
  suspendedRef: MutableRefObject<boolean>;
  /** What the reader just folded or toggled: follow again if that is at the end. */
  refoldedRef: MutableRefObject<Refolded>;
  /** A finished tool card opened at the latest, watched in case it is too tall to follow. */
  openedRef: MutableRefObject<OpenedToolCard | null>;
  /** "Show N more" was tapped: the owner goes to the messages once they are there. */
  expandingRef: MutableRefObject<boolean>;
  isLocked: () => boolean;
  lock: (preferred?: HTMLElement) => void;
  captureAnchor: (preferred?: HTMLElement) => void;
  unlockAndFollow: () => void;
}

/** The reader opened or folded something: tell the scroll owner before the page
 *  changes, so the thing they tapped is what holds still. */
export function useDisclosureTaps(scrollContainerRef: RefObject<HTMLDivElement | null>, owner: DisclosureOwner) {
  const { followHoldRef, gestureUntilRef, suspendedRef, refoldedRef, openedRef, expandingRef, isLocked, lock, captureAnchor, unlockAndFollow } = owner;
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const tapped = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== "Enter" && event.key !== " ") return;
      if (!(event.target instanceof Element)) return;
      forgetFollowRoomTool(followHoldRef.current, event.target);
      // TASK-4483: for a reader in history, a tool card opens and closes under its
      // header, which stays where it was clicked. At the latest the chat follows
      // on, so the card shows whole above the composer (openedToolCard.ts). Its
      // keys act on the element itself.
      const toggle = suspendedRef.current ? null : event.target.closest<HTMLElement>("[data-tool-toggle]");
      const inner = toggle && event.target.closest("button, a, summary, details, input");
      if (toggle && (event.type === "click" ? !inner || inner === toggle : event.target === toggle && toggle.tagName !== "BUTTON")) {
        gestureUntilRef.current = 0;
        const card = toggle.closest<HTMLElement>(".tool-card") ?? toggle;
        const tap = isLocked() ? "hold" : tapAtLatest(card, container);
        const kind = undoesOpening(openedRef.current, card, container) ? "undone" : "tool";
        openedRef.current = tap === "hold" ? null : tap;
        if (tap !== "hold") return;
        lock(card);
        refoldedRef.current = { kind, element: toggle };
        return;
      }
      if (event.type !== "click") return;
      // TASK-4824: the rest of the queue opens below the reply; folding it away
      // is going back to the reply.
      const more = suspendedRef.current ? null : event.target.closest<HTMLElement>("[data-queue-more]");
      if (more?.getAttribute("aria-expanded") === "true") return unlockAndFollow();
      if (more) {
        gestureUntilRef.current = 0;
        // Not the button: it moves below the messages it opens.
        expandingRef.current = true;
        lock();
        return;
      }
      // TASK-4268: opening a waiting message is reading it, so it holds still
      // even at the end of the chat, where the running reply would move it.
      const queued = suspendedRef.current ? null : event.target.closest<HTMLElement>("[data-queued-fold-button]");
      if (queued) {
        gestureUntilRef.current = 0;
        lock(queued);
        refoldedRef.current = queued.getAttribute("aria-expanded") === "true" ? { kind: "queued", element: queued } : null;
        return;
      }
      const disclosure = isLocked() ? event.target.closest<HTMLElement>("[data-reply-fold-button][data-scroll-anchor]") : null;
      if (disclosure) {
        gestureUntilRef.current = 0;
        captureAnchor(disclosure);
      }
    };
    container.addEventListener("click", tapped, true);
    container.addEventListener("keydown", tapped, true);
    return () => {
      container.removeEventListener("click", tapped, true);
      container.removeEventListener("keydown", tapped, true);
    };
  }, [scrollContainerRef, followHoldRef, gestureUntilRef, suspendedRef, refoldedRef, openedRef, expandingRef, isLocked, lock, captureAnchor, unlockAndFollow]);
}
