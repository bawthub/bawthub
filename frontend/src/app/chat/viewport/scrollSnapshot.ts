import { followedEndDistance, isAtFollowedEnd } from "./followedEnd";

export type ChatScrollMode = "following" | "locked";

export interface ChatScrollGeometry {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  /** Queued messages below the followed end (followedEnd.ts). */
  queueBelow?: number;
}

export interface ChatScrollSnapshot {
  mode: ChatScrollMode;
  isAtBottom: boolean;
  bottomDistance: number;
  /** Locked in the queue below the reply, not in history (useChatScrollLock). */
  readingQueue?: boolean;
}

export interface ChatScrollTransitionInput {
  geometry: ChatScrollGeometry;
  previousSnapshot: ChatScrollSnapshot;
  threshold?: number;
  /** Verified reader movement associated with a gesture or returning to the bottom. */
  userIntent?: boolean;
  /** This scroll event was caused by our own programmatic scroll (followBottom
   *  writing scrollTop). Geometry updates, mode does not. */
  programmatic?: boolean;
  /** A verified user move up off the true bottom (isUserLeavingBottom). Locks
   *  following even inside `threshold`, which only governs re-following. */
  userLeftBottom?: boolean;
  /** Their downward gesture got to where the page ended when it began. Content that
   *  grew meanwhile doesn't undo that: it counts as the bottom (TASK-4800). */
  reachedGestureEnd?: boolean;
}

export const CHAT_SCROLL_BOTTOM_THRESHOLD = 100;

/** Distance from the followed end, on either side of it. */
export function getChatScrollBottomDistance(geometry: ChatScrollGeometry): number {
  const distance = followedEndDistance(geometry);
  return geometry.queueBelow ? Math.abs(distance) : Math.max(0, distance);
}

export function resolveChatScrollSnapshot({
  geometry,
  previousSnapshot,
  threshold = CHAT_SCROLL_BOTTOM_THRESHOLD,
  userIntent = false,
  programmatic = false,
  userLeftBottom = false,
  reachedGestureEnd = false,
}: ChatScrollTransitionInput): ChatScrollSnapshot {
  const bottomDistance = getChatScrollBottomDistance(geometry);
  const isAtBottom = isAtFollowedEnd(geometry, threshold);
  // Our own scroll write: update geometry, never change mode.
  if (programmatic) {
    return { mode: previousSnapshot.mode, isAtBottom, bottomDistance };
  }
  // A held lock only releases when the USER returns to the bottom. Content can
  // shrink during the live → committed handoff (the in-flight row disappears,
  // terminal-only chrome mounts, and the virtualizer remeasures). The browser
  // may clamp scrollTop and emit a scroll event before our ResizeObserver has a
  // chance to restore the locked height floor. Treating that layout-induced
  // at-bottom geometry as an unlock drops the floor and lets the turn-complete
  // follow pin win — exactly the completion-only scroll-lock failure. Explicit
  // follow actions bypass this reducer through followBottom({ force: true }).
  if (isAtBottom || reachedGestureEnd) {
    const held = previousSnapshot.mode === "locked" ? !userIntent : userLeftBottom;
    return { mode: held ? "locked" : "following", isAtBottom, bottomDistance };
  }
  // Off the bottom: native scrollbar motion can be verified without an input
  // event, so honor userLeftBottom here as well as inside the threshold.
  if (previousSnapshot.mode === "locked" || userIntent || userLeftBottom) {
    return { mode: "locked", isAtBottom, bottomDistance };
  }
  return { mode: previousSnapshot.mode, isAtBottom, bottomDistance };
}
