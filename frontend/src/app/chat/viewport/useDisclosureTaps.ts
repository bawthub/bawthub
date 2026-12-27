import { useEffect, type MutableRefObject, type RefObject } from "react";
import { forgetFollowRoomTool, type FollowRoomHold } from "./contentFloor";

interface DisclosureOwner {
  followHoldRef: MutableRefObject<FollowRoomHold | null>;
  gestureUntilRef: MutableRefObject<number>;
  suspendedRef: MutableRefObject<boolean>;
  /** A queued message was just folded: follow again if that is back at the end. */
  refoldedRef: MutableRefObject<boolean>;
  isLocked: () => boolean;
  lock: (preferred?: HTMLElement) => void;
  captureAnchor: (preferred?: HTMLElement) => void;
}

/** The reader opened or folded something: tell the scroll owner before the page
 *  changes, so the thing they tapped is what holds still. */
export function useDisclosureTaps(scrollContainerRef: RefObject<HTMLDivElement | null>, owner: DisclosureOwner) {
  const { followHoldRef, gestureUntilRef, suspendedRef, refoldedRef, isLocked, lock, captureAnchor } = owner;
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const tapped = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== "Enter" && event.key !== " ") return;
      if (!(event.target instanceof Element)) return;
      forgetFollowRoomTool(followHoldRef.current, event.target);
      if (event.type !== "click") return;
      // TASK-4268: opening a waiting message is reading it, so it holds still
      // even at the end of the chat, where the running reply would move it.
      const queued = suspendedRef.current ? null : event.target.closest<HTMLElement>("[data-queued-fold-button]");
      if (queued) {
        gestureUntilRef.current = 0;
        lock(queued);
        refoldedRef.current = queued.getAttribute("aria-expanded") === "true";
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
  }, [scrollContainerRef, followHoldRef, gestureUntilRef, suspendedRef, refoldedRef, isLocked, lock, captureAnchor]);
}
