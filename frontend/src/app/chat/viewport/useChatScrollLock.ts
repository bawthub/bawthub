"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { releaseStreamingHeight } from "../StreamingHeightLock";
import { DEFAULT_TOOL_COLLAPSE_MOTION, useSyncToolCollapseMotion } from "../toolCollapseMotion";
import { useNativeScrollIntent } from "./useNativeScrollIntent";
import { isBrowserJumpUp, isUserLeavingBottom, isUserPositionChange, requiredScrollFloor } from "./scrollGeometry";
import { followedEndDistance, followScrollTop, isAtFollowedEnd, openedMessageInView, PAST_END_PX, queuedRowInView, queueWentAround, readScrollGeometry, readsQueue } from "./followedEnd";
import { CHAT_SCROLL_BOTTOM_THRESHOLD, getChatScrollBottomDistance, resolveChatScrollSnapshot, type ChatScrollGeometry, type ChatScrollSnapshot } from "./scrollSnapshot";
import { setLockedReader } from "./lockedReaders";
import { landingScrollTop } from "./backgroundJobsPane";
import { shareGestureEnd } from "./whenAboveView";
import { FollowRoomSettlement } from "./followRoomSettlement";
import { GestureEnd } from "./gestureEnd";
import { useOlderRowsHold } from "./olderRowsHold";
import { pageScrollTarget } from "./pageNavigation";
import { useBackgroundScrollKeys } from "./useBackgroundScrollKeys";
import { settleRefold, useDisclosureTaps, type Refolded } from "./useDisclosureTaps";
import { useOpenedToolCard } from "./openedToolCard";
import { discreteScrollDirection, isKeyboardScrollKey, isEditableElement, touchScrollDirection, type ScrollInput } from "./scrollInput";
import {
  contentViewportHeight,
  heldAtContentEnd,
  naturalContentBottom,
  recordFollowRoomHold,
  hasFollowRoom,
  releaseHeightAbove,
  settleFollowRoom,
  writeContentFloor,
  type FollowRoomHold,
} from "./contentFloor";
import {
  anchorAfterQueueChange,
  captureScrollAnchor,
  measureAnchorDelta,
  refreshRowFallback,
  anchorRowPresent,
  queuedRowsAfter,
  type ScrollAnchor,
} from "./scrollAnchor";

/**
 * Chat's scroll owner. Following pins to the bottom (above a tall queue: see
 * followedEnd.ts); locked holds the
 * reader's anchor. Locked retains only anchor-required room on content shrink,
 * capped at one viewport and reclaimed as the reader moves or content grows.
 * Following during a live turn (TASK-1101) retains the shrink as follow room —
 * capped at half a viewport, filled by later growth or gently settled after
 * tool quiet (TASK-1211) when collapse animation is enabled. See contentFloor.ts.
 * TanStack size compensation is disabled on its instance in MessageList.
 * Explicit navigation suspends this controller (including queued follows).
 */

/** How long a wheel / scroll-key / touchmove gesture counts as live user
 *  intent.  Scroll events within this window may lock the transcript even
 *  when the layout is shifting (streaming).  Must comfortably outlast the
 *  gap between the gesture event and the scroll events it produces. */
const USER_GESTURE_WINDOW_MS = 400;

/** Extra intent window granted when a touch DRAG ends.  iOS/Android momentum
 *  scrolling fires scroll events long after the finger lifts — with zero
 *  touchmove events — so without this window an upward flick mid-stream
 *  never locks (every coasting scroll event coincides with a layout shift
 *  and gets suppressed), and the next auto-follow yanks the view back to
 *  the bottom.  That was the "tool calls move my scroll position" bug. */
const TOUCH_MOMENTUM_WINDOW_MS = 1500;

/** A scrollTop correction smaller than this is noise (sub-pixel rect jitter);
 *  skip the write so we don't thrash the scroll position frame to frame. */
const ANCHOR_RESTORE_EPSILON_PX = 0.5;

/** Follow room may still be CREATED this long after the live turn ends: tool
 *  cards remount collapsed in the committed row and the live → committed
 *  handoff remeasures. Afterwards existing room only drains. */
const FOLLOW_ROOM_GRACE_MS = 2000;

/** Opening the rest of the queue shows this much of it, and keeps the reply above. */
const OPENED_QUEUE_FRACTION = 0.44;

const INITIAL_SNAPSHOT: ChatScrollSnapshot = {
  mode: "following",
  isAtBottom: true,
  bottomDistance: 0,
};

interface FollowOptions {
  force?: boolean;
  /** Keep pinning through a short post-commit measurement cascade. Terminal
   *  chrome can mount after the active-stream rAF loop stops; TanStack Virtual
   *  then updates its measured row over the next few frames. */
  settle?: boolean;
}

interface UseChatScrollLockOptions {
  botId?: string;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  threshold?: number;
  /** A turn is live for this pane (useTurnActive). Gates follow-room creation. */
  liveTurn?: boolean;
}

export function useChatScrollLock({
  botId,
  scrollContainerRef,
  threshold = CHAT_SCROLL_BOTTOM_THRESHOLD,
  liveTurn = false,
}: UseChatScrollLockOptions) {
  const [snapshot, setSnapshotState] = useState<ChatScrollSnapshot>(INITIAL_SNAPSHOT);
  const snapshotRef = useRef<ChatScrollSnapshot>(INITIAL_SNAPSHOT);
  /** Epoch ms until which scroll events count as user-driven.  Extended by
   *  wheel / scroll-key / touchmove gestures and by touch-drag release
   *  (momentum window).  NOT consumed per scroll event: during streaming,
   *  layout-induced scroll events interleave with the user's own, and a
   *  consume-on-read flag was routinely eaten by a layout event before the
   *  user's scroll arrived — leaving real gestures unable to lock. */
  const gestureUntilRef = useRef(0);
  /** Signed scroll direction from the actual wheel/key/finger motion. Retained
   *  through touch momentum so growth mid-gesture cannot freeze the anchor. */
  const gestureDirectionRef = useRef(0);
  const [gestureEnd] = useState(() => new GestureEnd());
  const lastTouchYRef = useRef<number | null>(null);
  /** Finger currently down on the scroll container. */
  const touchActiveRef = useRef(false);
  /** The current touch produced at least one touchmove (drag, not a tap). */
  const touchMovedRef = useRef(false);
  const scrollbarDragRef = useRef(false); // scrollbar press held (TASK-2687)
  /** The last controller-written scrollTop, pending its scroll event. */
  const writtenTopRef = useRef<number | null>(null);
  const rafIdsRef = useRef<number[]>([]);
  /** The pixel we hold in locked mode (see scrollAnchor.ts). */
  const anchorRef = useRef<ScrollAnchor | null>(null);
  /** Held by a queued message: the ones below it, should it leave the queue. */
  const queuedAfterRef = useRef<ScrollAnchor[]>([]);
  const lastGeometryRef = useRef<ChatScrollGeometry | null>(null);
  /** applyScrollCorrection, for handleScroll (declared before it). */
  const correctionRef = useRef<() => void>(() => {});
  // Absolute scroll position needed by the current reader, not a height peak.
  const heldScrollTopRef = useRef(0);
  const deferredCorrectionRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** When true, an external owner (deep-link landing) drives scroll; the
   *  controller's ResizeObserver stands down entirely. */
  const suspendedRef = useRef(false);
  /** TASK-4824: the locked reader is in the queue below the reply, not in history:
   *  nothing moves under them, and no history bar shows. */
  const readingQueueRef = useRef(false);
  /** The queue went and left the reader at the end: follow once their gesture is over. */
  const queueWentRef = useRef(false);
  /** "Show N more" was tapped: go to the messages once they are on the page. */
  const expandingRef = useRef(false);
  /** What the reader just folded or toggled: follow again if that is at the end. */
  const refoldedRef = useRef<Refolded>(null);
  /** Following-mode promise (TASK-1101); null whenever locked/suspended. */
  const followHoldRef = useRef<FollowRoomHold | null>(null);
  /** Epoch ms until which shrink may create follow room (Infinity while live). */
  const followRoomUntilRef = useRef(0);
  const collapseMotionRef = useRef(DEFAULT_TOOL_COLLAPSE_MOTION);
  const [followSettlement] = useState(() => new FollowRoomSettlement());
  useEffect(() => () => followSettlement.cancel(), [followSettlement]);

  useEffect(() => {
    if (liveTurn) followRoomUntilRef.current = Infinity;
    else if (followRoomUntilRef.current === Infinity) {
      followRoomUntilRef.current = Date.now() + FOLLOW_ROOM_GRACE_MS;
    }
  }, [liveTurn]);

  useEffect(() => {
    const owner = snapshotRef;
    setLockedReader(botId, owner, owner.current.mode === "locked");
    return () => setLockedReader(botId, owner, false);
  }, [botId]);

  const setSnapshot = useCallback((next: ChatScrollSnapshot) => {
    setLockedReader(botId, snapshotRef, next.mode === "locked");
    if (next.mode === "following") readingQueueRef.current = expandingRef.current = queueWentRef.current = false;
    const prev = snapshotRef.current;
    snapshotRef.current = { ...next, readingQueue: readingQueueRef.current };
    if (
      prev.mode !== next.mode ||
      prev.readingQueue !== snapshotRef.current.readingQueue ||
      prev.isAtBottom !== next.isAtBottom ||
      Math.round(prev.bottomDistance) !== Math.round(next.bottomDistance)
    ) {
      setSnapshotState(snapshotRef.current);
    }
  }, [botId]);

  const readGeometry = useCallback((): ChatScrollGeometry | null => {
    const el = scrollContainerRef.current;
    return el ? readScrollGeometry(el) : null;
  }, [scrollContainerRef]);

  const updateFromGeometry = useCallback((mode = snapshotRef.current.mode) => {
    const geometry = readGeometry();
    if (!geometry) return;
    setSnapshot({ mode, isAtBottom: isAtFollowedEnd(geometry, threshold), bottomDistance: getChatScrollBottomDistance(geometry) });
  }, [readGeometry, setSnapshot, threshold]);

  /** Capture the locked-mode hold target: the row at the top of the viewport, the
   *  waiting message the reader opened, or in the queue its first one in view. */
  const captureAnchor = useCallback((preferred?: HTMLElement) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const opened = preferred ?? openedMessageInView(el);
    const queued = opened ? undefined : queuedRowInView(el);
    anchorRef.current = queued ? { msgId: queued.dataset.msgId!, offset: queued.getBoundingClientRect().top - el.getBoundingClientRect().top }
      : captureScrollAnchor(el, opened);
    queuedAfterRef.current = queuedRowsAfter(el, anchorRef.current);
    heldScrollTopRef.current = el.scrollTop;
    followHoldRef.current = null; // locked owns the floor now
    followSettlement.cancel();
  }, [scrollContainerRef, followSettlement]);

  const releaseFloor = useCallback(() => {
    followSettlement.cancel();
    if (deferredCorrectionRef.current) clearTimeout(deferredCorrectionRef.current);
    deferredCorrectionRef.current = null;
    followHoldRef.current = null;
    const container = scrollContainerRef.current;
    if (container) writeContentFloor(container, 0);
  }, [scrollContainerRef, followSettlement]);

  const resumeFollowing = useCallback(() => {
    anchorRef.current = null; // following ⇒ no locked hold target
    releaseFloor();
    updateFromGeometry("following");
  }, [releaseFloor, updateFromGeometry]);

  // The natural child is observed separately: a min-height on its parent must
  // never hide subsequent shrink/growth from the controller.
  const resizeLockedFloor = useCallback((container: HTMLElement, target: number) => {
    const natural = naturalContentBottom(container);
    if (natural === null) return;
    writeContentFloor(container, requiredScrollFloor(natural, target, contentViewportHeight(container)));
  }, []);

  const clearScheduledFollow = useCallback(() => {
    for (const id of rafIdsRef.current) window.cancelAnimationFrame(id);
    rafIdsRef.current = [];
  }, []);

  const lock = useCallback((preferred?: HTMLElement) => {
    clearScheduledFollow();
    if (expandingRef.current || preferred?.closest("[data-held-sends]")) readingQueueRef.current = true;
    updateFromGeometry("locked");
    captureAnchor(preferred);
  }, [clearScheduledFollow, updateFromGeometry, captureAnchor]);

  const { openedRef, heldByOpened } = useOpenedToolCard(lock);

  const flickingDown = useCallback(() => Date.now() <= gestureUntilRef.current && gestureDirectionRef.current > 0, []);

  const noteUserScrollIntent = useCallback((event?: ScrollInput) => {
    gestureUntilRef.current = Math.max(gestureUntilRef.current, Date.now() + USER_GESTURE_WINDOW_MS);
    const direction = discreteScrollDirection(event);
    if (touchActiveRef.current) touchMovedRef.current = true;
    gestureDirectionRef.current = (event?.type === "touchmove" ? touchScrollDirection(event, lastTouchYRef) : direction) || gestureDirectionRef.current;
    clearScheduledFollow();
    // Latch the lock immediately when the gesture happens while the bottom is
    // already off screen (e.g. dragging further up through history). When the
    // gesture starts AT the bottom — a wheel/touch that hasn't moved the view
    // yet — geometry still reads at-bottom; the scroll event it produces a
    // moment later runs handleScroll with the gesture window open and locks
    // there. Either way, no follow can slip in between.
    const geometry = readGeometry();
    gestureEnd.note(geometry, gestureDirectionRef.current, snapshotRef.current.mode === "following", event?.timeStamp);
    const towardBottom = direction > 0;
    // After shrink the browser can already be at its maximum: a deliberate
    // downward gesture then produces NO scroll event. It still releases lock.
    if (geometry && snapshotRef.current.mode === "locked" && towardBottom
      && isAtFollowedEnd(geometry, threshold)) {
      return resumeFollowing();
    }
    if (geometry && !isAtFollowedEnd(geometry, threshold)
      && !(snapshotRef.current.mode === "following" && gestureEnd.reached(geometry, threshold))) {
      if (snapshotRef.current.mode !== "locked") readingQueueRef.current = readsQueue(scrollContainerRef.current!);
      updateFromGeometry("locked");
      captureAnchor();
    }
  }, [clearScheduledFollow, readGeometry, gestureEnd, threshold, updateFromGeometry, captureAnchor, resumeFollowing, scrollContainerRef]);

  /** Call before lastGeometryRef moves on: it still has the queue. */
  const noteQueueGone = useCallback((el: HTMLElement) => {
    if (snapshotRef.current.mode === "locked" && queueWentAround(el, lastGeometryRef.current, anchorRef.current, flickingDown(), threshold)) queueWentRef.current = true;
  }, [flickingDown, threshold]);

  // `afterLayout`: found while correcting for changed content, where swapped
  // rows can clamp the view far up and grow back to the same height.
  const readScroll = useCallback((afterLayout: boolean) => {
    const el = scrollContainerRef.current;
    const geometry = readGeometry();
    if (!el || !geometry) return;
    if (suspendedRef.current) { lastGeometryRef.current = geometry; return; }
    const previousSnapshot = snapshotRef.current;
    // User intent is window-based, not consumed per event: a recent gesture
    // (wheel / touchmove / scroll keys), an in-progress drag (touchmove keeps
    // refreshing the window), or post-flick momentum all count. A stationary
    // tap grants NO intent (see touch listeners below), so tapping mid-stream
    // can't lock the transcript.
    const hadUserIntent = Date.now() <= gestureUntilRef.current || scrollbarDragRef.current;
    // Our own anchor-correction write lands as a later scroll event. Match it
    // by value: a reader moving in the same frame produces a different top.
    const writtenTop = writtenTopRef.current;
    writtenTopRef.current = null;
    const wasProgrammatic = writtenTop !== null && Math.abs(geometry.scrollTop - writtenTop) <= ANCHOR_RESTORE_EPSILON_PX;
    const userPositionChanged = isUserPositionChange(
      lastGeometryRef.current, geometry, hadUserIntent, wasProgrammatic, gestureDirectionRef.current,
      previousSnapshot.mode === "locked",
    );
    const movedTowardBottom = geometry.scrollTop > (lastGeometryRef.current?.scrollTop ?? geometry.scrollTop);
    const userLeftBottom = previousSnapshot.mode === "following" && (isUserLeavingBottom(
      lastGeometryRef.current, geometry, hadUserIntent, wasProgrammatic, gestureDirectionRef.current,
    ) || (!afterLayout && isBrowserJumpUp(lastGeometryRef.current, geometry, wasProgrammatic)));
    // Back up out of the queue, exactly to where a follower rests.
    const backAtEnd = readingQueueRef.current && !movedTowardBottom && Math.abs(followedEndDistance(geometry)) <= PAST_END_PX
      && !openedMessageInView(el);
    // Up again, or a new queue to read: they are not waiting at the end.
    if ((userPositionChanged && !movedTowardBottom) || geometry.queueBelow) queueWentRef.current = false;
    noteQueueGone(el);
    if (scrollbarDragRef.current) gestureEnd.forget();
    lastGeometryRef.current = geometry;
    const next = resolveChatScrollSnapshot({
      geometry,
      previousSnapshot,
      threshold,
      // A clamp during momentum is not the user returning to the bottom.
      userIntent: previousSnapshot.mode === "locked" ? userPositionChanged && (movedTowardBottom || backAtEnd) : hadUserIntent,
      programmatic: wasProgrammatic,
      userLeftBottom,
      reachedGestureEnd: flickingDown() && gestureEnd.reached(geometry, threshold),
    });
    const reanchor = next.mode === "locked" && (userPositionChanged || previousSnapshot.mode !== "locked");
    if (reanchor) readingQueueRef.current = readsQueue(el);
    setSnapshot(next);
    // TASK-576: the reader released the lock by scrolling to the bottom.
    // Drop the height floor immediately — if they're inside its phantom
    // space, the browser clamps them to the real bottom, which IS the pin.
    if (previousSnapshot.mode === "locked" && next.mode === "following") {
      releaseFloor();
    }
    // TASK-2831: a following reader moved up without input is layout, not the
    // reader. The ops strip unmounting and remounting in one frame shrinks the
    // transcript's top padding and restores it: the browser clamps scrollTop
    // in between, but the box ends the same size, so no ResizeObserver fires
    // and the bottom stayed hidden under the composer. Re-pin it.
    if (previousSnapshot.mode === "following" && next.mode === "following" && !hadUserIntent
      && !wasProgrammatic && next.bottomDistance > ANCHOR_RESTORE_EPSILON_PX) {
      correctionRef.current();
    }
    // As the user scrolls within locked mode, keep the hold target current so
    // the next content resize re-pins where they are NOW, not where they were
    // when the lock first latched. Only re-anchor on real user-driven scrolls
    // (a programmatic restore writing scrollTop must not move the target).
    if (reanchor) {
      captureAnchor();
      resizeLockedFloor(el, geometry.scrollTop);
    }
  }, [readGeometry, setSnapshot, threshold, captureAnchor, releaseFloor, resizeLockedFloor, noteQueueGone, flickingDown, gestureEnd, scrollContainerRef]);
  const handleScroll = useCallback(() => readScroll(false), [readScroll]);

  const writeScrollTop = useCallback((el: HTMLElement, top: number) => {
    const before = el.scrollTop;
    el.scrollTop = top;
    if (el.scrollTop === before) return;
    writtenTopRef.current = el.scrollTop;
    lastGeometryRef.current = readGeometry();
  }, [readGeometry]);

  // Native scrolling can already have moved the div when a layout observer or
  // the active-stream frame runs, before React receives the scroll event.
  const noticePendingScroll = useCallback((el: HTMLElement, afterLayout = false) => {
    const previous = lastGeometryRef.current;
    if (previous && Math.abs(el.scrollTop - previous.scrollTop) > ANCHOR_RESTORE_EPSILON_PX) readScroll(afterLayout);
  }, [readScroll]);

  // Lightweight per-frame bottom pin for the ACTIVE-STREAM rAF loop (ChatUI).
  //
  // The in-flight bubble grows INSIDE an absolutely-positioned virtual row. On
  // each streamed chunk the row overflows immediately — `scrollHeight` jumps
  // that same frame — but the virtualizer only learns the new size one frame
  // later via its async measureElement ResizeObserver, so `getTotalSize()` (and
  // therefore both the RO path and MessageList's getTotalSize-keyed layout
  // effect) lag a frame. Result: frame A paints the overflow un-followed, frame
  // B the pin catches up — a per-chunk stall-then-jump (measured: scrollHeight
  // +26 with scrollTop flat, then scrollTop +54 next frame). Pinning straight to
  // `scrollHeight` every frame closes it, because scrollHeight is already
  // current at frame A. Guarded so it only acts while genuinely following and
  // never fights a live user gesture (which is how the user scrolls up to lock).
  const pinIfFollowing = useCallback(() => {
    if (suspendedRef.current) return;
    const el = scrollContainerRef.current;
    if (!el || snapshotRef.current.mode !== "following") return;
    noticePendingScroll(el);
    if (snapshotRef.current.mode !== "following" || Date.now() <= gestureUntilRef.current || heldByOpened(el)) return;
    const target = followScrollTop(el);
    if (Math.abs(el.scrollTop - target) > ANCHOR_RESTORE_EPSILON_PX) writeScrollTop(el, target);
  }, [scrollContainerRef, noticePendingScroll, writeScrollTop, heldByOpened]);

  // The synchronous core of position-holding, mode-aware. Factored out of the
  // ResizeObserver so it can ALSO be driven from a useLayoutEffect after the
  // virtualizer commits new row positions (see MessageList). The RO path is
  // deferred a frame relative to the virtualizer's React-state reposition, so
  // an above-viewport row resize paints a shifted layout (the "move") and only
  // gets corrected on the next RO tick (the "snap back up"). Running this from a
  // layout effect, in the SAME commit that repositions the rows, collapses both
  // frames into one — no move, no snap. Idempotent (epsilon guard), so the RO
  // backstop calling it again is harmless.
  const applyScrollCorrection = useCallback(function correctScroll() {
    if (suspendedRef.current) return; // external owner drives scroll
    const container = scrollContainerRef.current;
    if (!container) return;
    noticePendingScroll(container, true);
    noteQueueGone(container); // held room can keep the view, and its scroll event, still
    if (anchorRef.current && queuedAfterRef.current.length) {
      anchorRef.current = anchorAfterQueueChange(container, anchorRef.current, queuedAfterRef.current);
    }
    const gestureActive = Date.now() <= gestureUntilRef.current;
    // The queue they were reading has started or gone, and they are at the end of
    // what is left: new content follows, as it does for anyone there.
    if ((readingQueueRef.current || queueWentRef.current) && !gestureActive && !readScrollGeometry(container).queueBelow && !openedMessageInView(container, 1)
      && (queueWentRef.current || heldAtContentEnd(container, anchorRef.current, threshold))) resumeFollowing();
    const mode = snapshotRef.current.mode;
    if (gestureActive) {
      followSettlement.cancel();
      // One retry owner for both modes. An idle following pane with no room
      // must not acquire a new bottom pin merely because the reader nudged it.
      if (mode === "locked" || hasFollowRoom(followHoldRef.current)) {
        if (deferredCorrectionRef.current) clearTimeout(deferredCorrectionRef.current);
        deferredCorrectionRef.current = setTimeout(() => {
          deferredCorrectionRef.current = null;
          correctScroll();
        }, Math.max(1, gestureUntilRef.current - Date.now() + 1));
      }
    }

    if (mode === "following") {
      // A live gesture may be a flick upward to lock; don't fight it by
      // slamming back to the bottom. handleScroll will latch the lock.
      if (gestureActive) return;
      if (heldByOpened(container)) return void (snapshotRef.current.mode === "locked" && correctScroll());
      // Every settlement frame re-enters this owner's mode/gesture guards.
      releaseHeightAbove(container, followHoldRef.current);
      const room = settleFollowRoom(container, followHoldRef.current, Date.now() <= followRoomUntilRef.current,
        (retained, activity) => followSettlement.advance(retained, activity, correctScroll, collapseMotionRef.current),
        !collapseMotionRef.current);
      writeContentFloor(container, room.floor);
      writeScrollTop(container, followScrollTop(container));
      followHoldRef.current = recordFollowRoomHold(container, room);
      return;
    }

    // A fold is no parse flicker: a running reply's height guard gives it all back
    // now, or the end below is judged 200px short (TASK-4483).
    if (refoldedRef.current) releaseStreamingHeight(refoldedRef.current.element);
    const anchor = anchorRef.current;
    const hasAnchor = anchor && anchorRowPresent(container, anchor);
    const delta = hasAnchor ? measureAnchorDelta(container, anchor) : 0;
    const target = gestureActive
      ? heldScrollTopRef.current
      : hasAnchor ? container.scrollTop + delta : container.scrollTop;
    resizeLockedFloor(container, target);
    // Do not cancel native momentum, or rebase an anchor on a layout event.
    // Real user scrolls update the anchor in handleScroll instead. Always retry
    // after momentum expires, even when no further content resize arrives.
    if (gestureActive) return;
    if (!hasAnchor) {
      captureAnchor();
      return;
    }
    if (Math.abs(container.scrollTop - target) > ANCHOR_RESTORE_EPSILON_PX) {
      writeScrollTop(container, target);
    }
    refreshRowFallback(container, anchor);
    queuedAfterRef.current = queuedRowsAfter(container, anchor);
    heldScrollTopRef.current = container.scrollTop;
    const geometry = readScrollGeometry(container);
    // The next scroll is judged against the page as it is now. Content that grew
    // without moving the view (an opened card) left the old height here, and a
    // late jump to the new bottom was undone as a browser clamp (TASK-4483).
    lastGeometryRef.current = geometry;
    if (expandingRef.current && container.querySelector("[data-queue-extra]")) {
      expandingRef.current = false;
      const end = container.scrollTop + followedEndDistance(geometry);
      writeScrollTop(container, Math.max(container.scrollTop, end + Math.min(geometry.queueBelow ?? 0, geometry.clientHeight * OPENED_QUEUE_FRACTION)));
      captureAnchor();
      updateFromGeometry();
    } else if (readingQueueRef.current && !expandingRef.current && !openedMessageInView(container, 1) && !readsQueue(container)) {
      readingQueueRef.current = false;
      updateFromGeometry();
    }
    const refold = settleRefold(refoldedRef.current, container);
    if (refold === "wait") return;
    if (refold === "follow") resumeFollowing();
    refoldedRef.current = null;
  }, [scrollContainerRef, noticePendingScroll, writeScrollTop, captureAnchor, resizeLockedFloor, followSettlement, resumeFollowing, updateFromGeometry, noteQueueGone, threshold, heldByOpened]);

  correctionRef.current = applyScrollCorrection;

  useSyncToolCollapseMotion(collapseMotionRef, followHoldRef, applyScrollCorrection);

  const followBottom = useCallback((options: FollowOptions = {}) => {
    if (suspendedRef.current) return;
    const container = scrollContainerRef.current;
    if (container && !options.force) noticePendingScroll(container);
    if (snapshotRef.current.mode === "locked" && !options.force) return;

    clearScheduledFollow();
    // TASK-576: leaving a lock drops its phantom room. Already following, the
    // floor is follow room (TASK-1101) and must survive completion/focus/send
    // follows — new content fills it instead of the transcript falling back.
    if (snapshotRef.current.mode === "locked") releaseFloor();
    anchorRef.current = null; // following ⇒ no locked hold target
    updateFromGeometry("following");

    const pin = (force = false) => {
      if (suspendedRef.current || snapshotRef.current.mode !== "following") return;
      if (Date.now() <= gestureUntilRef.current) return;
      const el = scrollContainerRef.current;
      if (!el) return;
      if (!force) noticePendingScroll(el);
      if (snapshotRef.current.mode !== "following" || heldByOpened(el)) return;
      writeScrollTop(el, followScrollTop(el));
      updateFromGeometry("following");
    };

    pin(options.force);
    const remainingFrames = options.settle ? 4 : 1;
    let frames = 0;
    const settle = () => {
      pin();
      frames += 1;
      if (frames < remainingFrames) {
        rafIdsRef.current.push(window.requestAnimationFrame(settle));
      } else {
        rafIdsRef.current.push(window.requestAnimationFrame(() => updateFromGeometry()));
      }
    };
    rafIdsRef.current.push(window.requestAnimationFrame(settle));
  }, [clearScheduledFollow, scrollContainerRef, updateFromGeometry, releaseFloor, noticePendingScroll, writeScrollTop, heldByOpened]);

  // ChatUI reuses this controller between bots. Navigation starts at the real
  // tail, never at the departing bot's watermark/reader anchor (TASK-1112).
  // Reset before paint; history's existing follow requests handle late loads.
  const previousBotRef = useRef(botId);
  useLayoutEffect(() => {
    if (previousBotRef.current === botId) return;
    previousBotRef.current = botId;
    clearScheduledFollow();
    if (deferredCorrectionRef.current) clearTimeout(deferredCorrectionRef.current);
    deferredCorrectionRef.current = null;
    gestureUntilRef.current = 0;
    gestureDirectionRef.current = 0;
    gestureEnd.forget();
    lastTouchYRef.current = null;
    touchActiveRef.current = false;
    touchMovedRef.current = false;
    writtenTopRef.current = null;
    anchorRef.current = null;
    lastGeometryRef.current = null;
    readingQueueRef.current = expandingRef.current = false;
    heldScrollTopRef.current = 0;
    followRoomUntilRef.current = liveTurn ? Infinity : 0;
    releaseFloor();
    updateFromGeometry("following");
    // Do not steal scroll from an explicit deep-link landing while suspended.
    followBottom({ force: true, settle: true });
  }, [botId, scrollContainerRef, liveTurn, clearScheduledFollow, releaseFloor, updateFromGeometry, followBottom, gestureEnd]);

  const unlockAndFollow = useCallback((options: Omit<FollowOptions, "force"> = {}) => {
    // Explicit "take me to the bottom" — drop any residual gesture/momentum
    // intent so the settle scroll events can't immediately re-lock.
    gestureUntilRef.current = 0;
    touchMovedRef.current = false;
    followBottom({ ...options, force: true });
  }, [followBottom]);

  /** Explicit page navigation belongs to this scroll owner, just like following. */
  /** A deliberate reader move (page buttons, scroll keys): lock where it lands. */
  const scrollUserTo = useCallback((targetTop: (el: HTMLElement) => number, holds?: HTMLElement) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    clearScheduledFollow();
    suspendedRef.current = false;
    gestureUntilRef.current = gestureDirectionRef.current = 0;
    updateFromGeometry("locked");
    // Instant movement avoids smooth-scroll/anchor-correction contention and
    // respects reduced motion without a second animation owner.
    writeScrollTop(el, targetTop(el));
    readingQueueRef.current = readsQueue(el);
    updateFromGeometry("locked");
    captureAnchor(holds);
  }, [scrollContainerRef, clearScheduledFollow, updateFromGeometry, captureAnchor, writeScrollTop]);
  /** All the way down by key: the true bottom, below any queue. */
  const scrollToEnd = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el || !readScrollGeometry(el).queueBelow) return unlockAndFollow();
    scrollUserTo((node) => node.scrollHeight - node.clientHeight);
  }, [scrollContainerRef, unlockAndFollow, scrollUserTo]);
  /** Put a tool card at the top of the view, clear of the bars over it, and hold it there. */
  const landOnCard = useCallback((card: HTMLElement) => scrollUserTo((el) => landingScrollTop(card, el), card), [scrollUserTo]);
  const scrollPage = useCallback((direction: "previous" | "next") => scrollUserTo((el) => pageScrollTarget(el.scrollTop, el.scrollHeight, el.clientHeight, direction)), [scrollUserTo]);

  /** Suspend/resume the controller while an external owner drives scroll
   *  (the deep-link anchor landing). On resume, re-capture so a stale anchor
   *  from before the landing can't yank the view. */
  const setScrollSuspended = useCallback((suspended: boolean) => {
    const was = suspendedRef.current;
    suspendedRef.current = suspended;
    if (suspended) {
      clearScheduledFollow();
      releaseFloor();
    }
    if (was && !suspended) {
      anchorRef.current = null; // force a fresh capture on the next resize
      updateFromGeometry();
    }
  }, [updateFromGeometry, clearScheduledFollow, releaseFloor]);

  // The in-phase correction, exposed so MessageList can call it from a
  // useLayoutEffect right after the virtualizer repositions rows (before
  // paint). This is what actually holds position now; the ResizeObserver below
  // is only a backstop.
  const restoreLockedAnchor = useOlderRowsHold(scrollContainerRef, { anchorRef, heldScrollTopRef, gestureUntilRef, suspendedRef, snapshotRef, writeScrollTop }, applyScrollCorrection);

  // Backstop position-holding engine. The PRIMARY correction is now
  // restoreLockedAnchor, driven synchronously from MessageList's layout effect
  // in the same commit the virtualizer moves rows. This RO still fires for
  // resizes that DON'T originate from a virtualizer React commit (image/font
  // decode the observer sees directly), where there's no layout effect to ride.
  // Both share applyScrollCorrection and are idempotent (epsilon guard), so the
  // overlap is harmless.
  useEffect(() => {
    const container = scrollContainerRef.current;
    const content = container?.firstElementChild as HTMLElement | null;
    if (!container || !content) return;

    const ro = new ResizeObserver(() => applyScrollCorrection());
    // Observe inputs only: the viewport and natural transcript below. Correction
    // writes content.minHeight to preserve shrink room; observing that output
    // feeds our own floor changes back into the same ResizeObserver delivery,
    // causing "loop completed with undelivered notifications". Keep synchronous
    // correction (no extra animation frame) so the reader's anchor cannot flash.
    ro.observe(container);
    let natural: HTMLElement | null = null;
    const observeNatural = () => {
      const next = container.querySelector<HTMLElement>("[data-chat-natural-content]");
      if (next === natural) return;
      if (natural) ro.unobserve(natural);
      natural = next;
      // border-box: the transcript's top padding follows the ops strip and
      // event row heights (--ops-strip-offset). A padding change leaves the
      // content box the same size, so a content-box observer never fired and
      // the followed bottom slid under the composer for a frame (TASK-2831).
      if (natural) ro.observe(natural, { box: "border-box" });
    };
    observeNatural();
    // History may mount after this effect, and a same-height live→committed
    // replacement can move content INSIDE the row without resizing its box.
    const mutations = new MutationObserver(() => {
      observeNatural();
      applyScrollCorrection();
    });
    mutations.observe(content, { childList: true, subtree: true, characterData: true, attributeFilter: ["hidden"] });
    return () => { mutations.disconnect(); ro.disconnect(); };
  }, [scrollContainerRef, applyScrollCorrection]);

  const isLocked = useCallback(() => snapshotRef.current.mode === "locked", []);
  useDisclosureTaps(scrollContainerRef, { followHoldRef, gestureUntilRef, suspendedRef, refoldedRef, openedRef, expandingRef, isLocked, lock, captureAnchor, unlockAndFollow });

  useEffect(() => {
    updateFromGeometry();
    lastGeometryRef.current = readGeometry();
    return () => {
      clearScheduledFollow();
      if (deferredCorrectionRef.current) clearTimeout(deferredCorrectionRef.current);
    };
  }, [clearScheduledFollow, updateFromGeometry, readGeometry]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    return shareGestureEnd(container, () => (touchActiveRef.current || scrollbarDragRef.current
      ? Math.max(gestureUntilRef.current, Date.now() + USER_GESTURE_WINDOW_MS) : gestureUntilRef.current));
  }, [scrollContainerRef]);

  useNativeScrollIntent(scrollContainerRef, {
    gestureUntilRef, gestureDirectionRef, lastTouchYRef, touchActiveRef, touchMovedRef, scrollbarDragRef,
  }, USER_GESTURE_WINDOW_MS, TOUCH_MOMENTUM_WINDOW_MS);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isKeyboardScrollKey(event)) return;
      if (isEditableElement(document.activeElement)) return;
      if (!(event.target instanceof Node) || !scrollContainerRef.current?.contains(event.target)) return;
      noteUserScrollIntent(event);
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [noteUserScrollIntent, scrollContainerRef]);

  useBackgroundScrollKeys({ scrollContainerRef, scrollPage, scrollUserTo, scrollToEnd, unlockAndFollow, threshold });

  return {
    snapshot,
    mode: snapshot.mode,
    isLocked: snapshot.mode === "locked",
    isFollowing: snapshot.mode === "following",
    isAtBottom: snapshot.isAtBottom,
    showScrollButton: !snapshot.readingQueue && (snapshot.mode === "locked" || !snapshot.isAtBottom),
    snapshotRef,
    handleScroll,
    noteUserScrollIntent,
    followBottom,
    pinIfFollowing,
    unlockAndFollow,
    scrollPage,
    landOnCard,
    lock,
    updateFromGeometry,
    captureAnchor,
    setScrollSuspended,
    restoreLockedAnchor,
  };
}
