/** Swipe-up-to-dismiss for touch ticker pills. Pure so the thresholds are unit
 * tested; NotificationToast wires it to pointer events. Only upward travel
 * counts: downward and sideways movement never moves or dismisses a pill. */

/** Movement under this (px, any direction) is still a tap. */
export const SWIPE_SLOP_PX = 8;
/** Upward travel that always dismisses on release. */
export const SWIPE_DISMISS_PX = 44;
/** A quick flick dismisses after this much upward travel... */
export const SWIPE_FLICK_MIN_PX = 16;
/** ...when released at or faster than this upward speed (px/ms). */
export const SWIPE_FLICK_VELOCITY = 0.5;

/** Release velocity older than this (ms since the last move) counts as zero:
 * a drag that paused before release is not a flick. */
export const SWIPE_VELOCITY_STALE_MS = 100;

export type SwipeOutcome = "tap" | "dismiss" | "snap";

/** Visual upward offset (≤ 0) the pill follows while the finger moves. */
export function swipeOffset(dy: number): number {
  return Math.min(0, dy);
}

/** Upward-dominant travel: the only movement the pill follows. */
export function isUpwardDrag(dx: number, dy: number): boolean {
  return -dy > Math.abs(dx);
}

/** Velocity to judge at release, zeroed if the finger paused first. */
export function releaseVelocity(velocity: number, lastMoveT: number, releaseT: number): number {
  return releaseT - lastMoveT > SWIPE_VELOCITY_STALE_MS ? 0 : velocity;
}

/** True once a gesture has moved far enough that it is no longer a tap. */
export function isSwipeGesture(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) >= SWIPE_SLOP_PX;
}

/**
 * Release decision. `dy` is total vertical travel (negative = up), `velocity`
 * the release speed in px/ms (negative = up). Sideways-dominant or downward
 * gestures snap back without dismissing.
 */
export function swipeOutcome(dx: number, dy: number, velocity: number): SwipeOutcome {
  if (!isSwipeGesture(dx, dy)) return "tap";
  const up = -dy;
  if (up <= 0 || Math.abs(dx) > up) return "snap";
  if (up >= SWIPE_DISMISS_PX) return "dismiss";
  if (up >= SWIPE_FLICK_MIN_PX && velocity <= -SWIPE_FLICK_VELOCITY) return "dismiss";
  return "snap";
}
