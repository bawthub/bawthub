// Hangover before declaring TTS idle. When a turn's `done` frame arrives the
// worklet still has a short tail buffered; without a hangover `speaking` would
// flicker off-then-on across the gap and churn the iOS audio-session
// suspend/resume (TASK-447). Only treat sustained silence as idle.
const IDLE_HANGOVER_MS = 900;
// TASK-3169: the server sends no `done` when it cancels a turn (an aborted
// turn, turn_complete(cancelled)), so the turn latch, and with it the composer's
// Stop audio button, stayed on over silence forever. A turn with no audio or
// lifecycle frame for this long and nothing left to play is over; a late frame
// re-opens it.
export const TURN_STALL_MS = 12_000;

/** Whether an open turn has gone silent long enough to count as ended. */
export function turnStalled(turnOpen: boolean, bufferedSeconds: number, sinceProgressMs: number): boolean {
  return turnOpen && bufferedSeconds <= 0.05 && sinceProgressMs >= TURN_STALL_MS;
}

/**
 * Whether TTS still counts as speaking: audio is busy now, or it was within the
 * idle hangover. TASK-3003: `lastActiveAt` is null until audio has played, so
 * the first 900 ms after a page load (performance.now() starts near 0) don't
 * count as a hangover. They did, and every page open with Speak on paused the
 * phone's music for a moment and then let it resume.
 */
export function speechActive(busy: boolean, now: number, lastActiveAt: number | null): boolean {
  return busy || (lastActiveAt !== null && now - lastActiveAt < IDLE_HANGOVER_MS);
}

// TASK-3479: chat TTS listener reconnect backoff, reset on "ready".
const RECONNECT_DELAY_MS = 1500;
const RECONNECT_MAX_DELAY_MS = 30_000;
export function reconnectDelayMs(attempt: number): number {
  return Math.min(RECONNECT_DELAY_MS * 2 ** Math.max(0, attempt), RECONNECT_MAX_DELAY_MS);
}
