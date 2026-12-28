import { useEffect, type MutableRefObject, type RefObject } from "react";
import { forgetFollowRoomTool, type FollowRoomHold } from "./contentFloor";

export type Refolded = { kind: "queued" | "tool"; element: HTMLElement } | null;

interface DisclosureOwner {
  followHoldRef: MutableRefObject<FollowRoomHold | null>;
  gestureUntilRef: MutableRefObject<number>;
  suspendedRef: MutableRefObject<boolean>;
  /** What the reader just folded or toggled: follow again if that is at the end. */
  refoldedRef: MutableRefObject<Refolded>;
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
      // TASK-4483: a tool card opens and closes under its header, which stays
      // where it was clicked, also at the end of the chat, where following the
      // bottom would carry it away. Its keys act on the element itself.
      const toggle = suspendedRef.current ? null : event.target.closest<HTMLElement>("[data-tool-toggle]");
      const inner = toggle && event.target.closest("button, a, summary, details, input");
      if (toggle && (event.type === "click" ? !inner || inner === toggle : event.target === toggle && toggle.tagName !== "BUTTON")) {
        gestureUntilRef.current = 0;
        lock(toggle.closest<HTMLElement>(".tool-card") ?? toggle);
        refoldedRef.current = { kind: "tool", element: toggle };
        return;
      }
      if (event.type !== "click") return;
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
  }, [scrollContainerRef, followHoldRef, gestureUntilRef, suspendedRef, refoldedRef, isLocked, lock, captureAnchor]);
}
