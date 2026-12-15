/**
 * TASK-3100: the call button sits right beside the dictation mic. A tap meant
 * to stop dictation that lands on the call button started a full phone call
 * nobody asked for. While dictation is running, and for a moment after the
 * mic is tapped, a call-button tap is treated as a missed mic tap.
 */

const GRACE_MS = 1500;

let dictating = false;
let lastMicTap = 0;

export function noteMicTap(now = Date.now()): void {
  lastMicTap = now;
}

export function setDictating(on: boolean): void {
  dictating = on;
}

/** Why a call-button tap right now is probably a missed mic tap, or null. */
export function callTapBlockedBy(now = Date.now()): "dictating" | "mic-tap" | null {
  if (dictating) return "dictating";
  if (now - lastMicTap < GRACE_MS) return "mic-tap";
  return null;
}
