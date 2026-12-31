/**
 * TASK-4808: how late a drawn mouth shows a sound that reaches its analyser.
 * Drawing is part of it, and only the device itself can say how long that takes.
 */

/** The analyser's window and the mouth's own easing. */
const READING_SECONDS = 0.02;
/** Until a draw has been timed: the reading, and half a frame at 60 a second. */
const UNTIMED_SECONDS = 0.03;
/** A finished picture waits for the screen's next refresh. */
const REFRESH_SECONDS = 1 / 60;
/** Slower than this is a hiccup, not how the device draws. */
const LONGEST_SECONDS = 0.3;
const KEPT_DRAWS = 5;

let frameSeconds = 0;
let draws: number[] = [];

/** One frame was drawn, this long after the one before. */
export function noteFrame(seconds: number): void {
  if (!(seconds > 0) || seconds > LONGEST_SECONDS) return;
  frameSeconds = frameSeconds ? frameSeconds + (seconds - frameSeconds) * 0.05 : seconds;
}

/** From reading the sound to the graphics chip being done with that frame. */
export function noteDraw(seconds: number): void {
  draws.push(Math.min(LONGEST_SECONDS, seconds));
  if (draws.length > KEPT_DRAWS) draws.shift();
}

/** No avatar is drawn any more. */
export function forgetDraws(): void {
  frameSeconds = 0;
  draws = [];
}

const middle = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];

/** Seconds from a sound at the analyser to the mouth showing it. A frame stays up
 * until the next one, so on average it is half a frame old. */
export function mouthLag(): number {
  if (!draws.length || !frameSeconds) return UNTIMED_SECONDS;
  return READING_SECONDS + frameSeconds / 2 + middle(draws) + REFRESH_SECONDS;
}

/** For the call's log. */
export function drawFacts(): { avatarFps: number | null; avatarDrawMs: number | null } {
  return {
    avatarFps: frameSeconds ? Math.round(1 / frameSeconds) : null,
    avatarDrawMs: draws.length ? Math.round(middle(draws) * 1000) : null,
  };
}
