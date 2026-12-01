export interface InFlightGraceSnapshot {
  isInFlight: boolean;
  graceActive: boolean;
  /** Whether this bubble was visible during the preceding render. */
  wasInFlight: boolean;
}

/**
 * Keep the already-painted live bubble visible on the first terminal render.
 *
 * React effects run after that render has committed. Relying only on an effect
 * to enable the grace period therefore paints one frame with no assistant
 * bubble before the terminal message is projected into the virtual list. The
 * preceding user bubble becomes the visible tail for that frame and appears to
 * flash. `wasInFlight` bridges that first render; `graceActive` takes over once
 * the effect runs and owns the remainder of the timeout.
 */
export function shouldShowInFlightBubble({
  isInFlight,
  graceActive,
  wasInFlight,
}: InFlightGraceSnapshot): boolean {
  return isInFlight || graceActive || wasInFlight;
}
