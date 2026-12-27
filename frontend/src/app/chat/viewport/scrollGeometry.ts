import type { ChatScrollGeometry } from "./useChatScrollLock";

/** Preserve only the room needed by the current anchor, never a historical
 * transcript height. A removed/replaced answer cannot leave pages of padding. */
export function requiredScrollFloor(
  naturalHeight: number,
  targetScrollTop: number,
  viewportHeight: number,
): number {
  const required = Math.max(0, targetScrollTop) + viewportHeight;
  // Within a pixel is rounding, not missing content.
  return required > naturalHeight + 1
    ? Math.min(Math.ceil(required), naturalHeight + viewportHeight)
    : 0;
}

/** Most blank room a following reader may be shown below the live tail. Past
 * this, a shrink lets content fall back by the excess instead of showing a
 * mostly-empty viewport. */
export const FOLLOW_ROOM_MAX_VIEWPORT_FRACTION = 0.5;

/** TASK-1101: while following a live turn, content shrink (a tool card
 * collapsing on completion) must not pull the transcript back down. Keep the
 * previously pinned bottom as reserved room below the natural content; new
 * growth fills it before the view moves again. `preservedBottom` is already
 * corrected for shifts above the anchor, so removed history never becomes room. */
export function followRoomFloor(
  naturalBottom: number,
  preservedBottom: number,
  viewportHeight: number,
): number {
  const room = Math.min(preservedBottom - naturalBottom, viewportHeight * FOLLOW_ROOM_MAX_VIEWPORT_FRACTION);
  // Keep fractional progress: rounding up would refill each settlement frame
  // and eventually restart its quiet timer. DOM scrollHeight may round, but
  // the recorded floor/promise must retain the actual sub-pixel room.
  return room > 0.5 ? naturalBottom + room : 0;
}

/** A recent gesture is not proof that a scroll event came from that gesture:
 * content/viewport shrink can clamp scrollTop during the same momentum window.
 *
 * `held` = the reader is already locked. iOS momentum can coast well past any
 * fixed intent window; those late scroll events carry no touch events at all.
 * With overflow-anchor disabled, layout cannot move scrollTop without also
 * changing scrollHeight/clientHeight, so a locked, non-programmatic move over
 * stable geometry IS the reader. Without this, the anchor stays at the
 * window-expiry position and the next DOM mutation snaps the reader back. */
export function isUserPositionChange(
  previous: ChatScrollGeometry | null,
  next: ChatScrollGeometry,
  hasIntent: boolean,
  programmatic: boolean,
  gestureDirection: number = 0,
  held: boolean = false,
): boolean {
  if (programmatic || previous === null) return false;
  const movement = next.scrollTop - previous.scrollTop;
  if (Math.abs(movement) <= 0.5) return false;
  if (Math.abs(previous.clientHeight - next.clientHeight) > 1) return false;
  const stableHeight = Math.abs(previous.scrollHeight - next.scrollHeight) <= 1;
  if (stableHeight) return hasIntent || held;
  // With native anchoring off, a content resize only moves scrollTop if it
  // clamps to the new bottom. A real move away from that limit can coincide
  // with both a growing answer and a shrinking tool card.
  const awayFromClamp = next.scrollHeight - next.clientHeight - next.scrollTop > CHAT_SCROLL_ESCAPE_PX;
  if (!hasIntent) return held && awayFromClamp;
  return (awayFromClamp || next.scrollHeight >= previous.scrollHeight) && movement * gestureDirection > 0;
}

/** Off-bottom distance that counts as leaving, beyond sub-pixel/rounding noise. */
export const CHAT_SCROLL_ESCAPE_PX = 2;

/** The reader moved UP off the true bottom. The bottom threshold is re-follow
 * stickiness for returning readers; it must not swallow a small deliberate
 * scroll-up, or the next unrelated idle mutation/resize pins the reader back.
 * Native scrollbar movement needs no wheel/key/touch event. Ignore viewport
 * resizing, a shrink clamp (which lands at the new bottom), and elastic bounce. */
export function isUserLeavingBottom(
  previous: ChatScrollGeometry | null,
  next: ChatScrollGeometry,
  hasIntent: boolean,
  programmatic: boolean,
  gestureDirection: number = 0,
): boolean {
  if (!previous || next.scrollTop >= previous.scrollTop || (hasIntent && gestureDirection > 0)) return false;
  if (next.scrollHeight - next.scrollTop - next.clientHeight <= CHAT_SCROLL_ESCAPE_PX) return false;
  // Leaving the bottom needs reader input: wheel, key, touch or a scrollbar
  // press (the hook's pointer tracking). Without one, even a move over stable
  // geometry can be layout (turn completion swaps rows and collapses activity
  // across frames), so it never detaches a following reader.
  if (!hasIntent) return false;
  return isUserPositionChange(previous, next, false, programmatic, 0, true);
}

/** The browser scrolled a following pane itself: Find on Page, or focus landing
 * on something far up. These send no wheel, key or touch (TASK-3903). Find
 * centres its match, so the jump is at least about half the pane; the layout
 * slips that must stay pinned (TASK-2831, a status strip coming back) are a row
 * or two. Content that changed size is never a jump. */
export function isBrowserJumpUp(previous: ChatScrollGeometry | null, next: ChatScrollGeometry, programmatic: boolean): boolean {
  return !!previous && !programmatic
    && Math.abs(previous.scrollHeight - next.scrollHeight) <= 1
    && Math.abs(previous.clientHeight - next.clientHeight) <= 1
    && previous.scrollTop - next.scrollTop >= next.clientHeight / 3;
}
