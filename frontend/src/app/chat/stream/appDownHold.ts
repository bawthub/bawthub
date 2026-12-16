/**
 * TASK-3257: a send made while the app is restarting is held in this page and
 * sent, in order, when the app stream comes back, instead of failing with a
 * raw "turn-state lookup failed: HTTP 502".
 *
 * Only failures that prove nothing reached the app are held: the active-turn
 * lookup (sent before any delivery) answering 502/503/504 or not answering.
 */
import { onAppResync } from "./appResync";
import { SteerRequestError } from "./steerRequest";

const UNREACHABLE = /^Could not verify the active turn: turn-state lookup failed: (HTTP 50[234]|(?!HTTP ).+)$/;

/** True when a send failed only because the app was unreachable before delivery. */
export function failedBeforeAppReached(error: unknown): boolean {
  return error instanceof SteerRequestError && error.stage === "lookup" && UNREACHABLE.test(error.message);
}

/** A held message's retry found the app still down; it stays first in line. */
export class AppStillDownError extends Error {
  constructor() { super("The app is still restarting"); this.name = "AppStillDownError"; }
}

export const HELD_SEND_NOTICE = "The server is restarting. Your message waits here and is sent when it's back; keep this page open.";

interface HeldSend { botId: string; messageId: string; text: string; send: () => Promise<void> }

const held: HeldSend[] = [];
let unsubscribe: (() => void) | null = null;
let draining = false;
/** A re-send hit the outage again during a drain: stop until the next resync. */
let stalled = false;

/**
 * Queue a send for the app's return. Each entry's `send` re-sends it; the
 * queue drains oldest first, one at a time, on the next `app:resync`.
 */
export function holdSendUntilAppBack(entry: HeldSend, listen = onAppResync): void {
  held.push(entry);
  if (unsubscribe) return;
  unsubscribe = listen(() => { void drain(); });
}

async function drain(): Promise<void> {
  if (draining) return;
  draining = true;
  stalled = false;
  try {
    while (held.length && !stalled) {
      const next = held.shift()!;
      try { await next.send(); } catch (error) {
        // Still down: the same entry goes back first and waits for the next resync.
        if (error instanceof AppStillDownError) { held.unshift(next); stalled = true; }
        else console.error("[ChatUI] held send failed", error);
      }
    }
  } finally {
    draining = false;
    if (!held.length) { unsubscribe?.(); unsubscribe = null; }
  }
}

/** Messages waiting for the app, for tests and the restart strip. */
export function heldSendCount(): number {
  return held.length;
}

export function resetHeldSendsForTest(): void {
  held.length = 0;
  unsubscribe?.();
  unsubscribe = null;
  draining = false;
  stalled = false;
}
