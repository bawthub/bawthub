import { useCallback, useRef, type MutableRefObject, type RefObject } from "react";
import type { Message } from "../useChatStore";
import { anchorRowPresent, measureAnchorDelta, moveAnchor, type ScrollAnchor } from "./scrollAnchor";

/** Has an older page been put above what was loaded, since the last call? Call once per commit. */
export function useOlderRowsLanded(): (messages: Message[]) => boolean {
  const oldestRef = useRef<string | undefined>(undefined);
  return useCallback((messages) => {
    const previous = oldestRef.current;
    oldestRef.current = messages[0]?.id;
    return !!previous && previous !== oldestRef.current && messages.some((message) => message.id === previous);
  }, []);
}

interface ScrollOwner {
  anchorRef: RefObject<ScrollAnchor | null>;
  heldScrollTopRef: MutableRefObject<number>;
  gestureUntilRef: MutableRefObject<number>;
  suspendedRef: RefObject<boolean>;
  snapshotRef: RefObject<{ mode: string }>;
  writeScrollTop: (el: HTMLElement, top: number) => void;
}

/**
 * The scroll owner's correction, told whether this commit put an older page
 * above the reader. Any other correction waits out a scroll gesture, but this
 * one is a whole page: waiting shows the wrong messages, and the next scroll
 * event re-anchors to them (TASK-4734). Move by what was inserted, on top of
 * however far the reader has scrolled since the anchor was captured.
 */
export function useOlderRowsHold(scrollContainerRef: RefObject<HTMLElement | null>, owner: ScrollOwner, correct: () => void) {
  const { anchorRef, heldScrollTopRef, gestureUntilRef, suspendedRef, snapshotRef, writeScrollTop } = owner;
  return useCallback((olderRowsLanded = false) => {
    const container = scrollContainerRef.current;
    const anchor = anchorRef.current;
    if (olderRowsLanded && container && anchor && !suspendedRef.current
      && snapshotRef.current.mode === "locked" && anchorRowPresent(container, anchor)) {
      const inserted = container.scrollTop + measureAnchorDelta(container, anchor) - heldScrollTopRef.current;
      writeScrollTop(container, container.scrollTop + inserted);
      gestureUntilRef.current = 0; // rows still being measured correct at once; the next touchmove reopens it
      // Keep holding the same message. A fresh capture could pick one of the new
      // rows, which is about to change height as it is measured.
      moveAnchor(anchor, measureAnchorDelta(container, anchor));
      heldScrollTopRef.current = container.scrollTop;
    }
    correct();
  }, [scrollContainerRef, anchorRef, heldScrollTopRef, gestureUntilRef, suspendedRef, snapshotRef, writeScrollTop, correct]);
}
