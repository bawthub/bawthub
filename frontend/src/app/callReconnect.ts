/**
 * TASK-4199: when a call's connection drops, dial again: at once, then after
 * short pauses, for up to RECONNECT_FOR_MS. This decides whether and when; the
 * call engine owns the socket and the microphone.
 */
export const RECONNECT_FOR_MS = 30_000;
const PAUSES_MS = [0, 500, 1_000, 2_000, 3_000];
/** A connection lost again this soon is still the same outage. */
const SETTLED_MS = 5_000;

export const RECONNECTING = "Connection lost. Reconnecting…";
export const RECONNECT_FAILED = "The call dropped and couldn't reconnect. Try calling again.";

/** Closes the network or a restarting server causes. The rest are the server's own decision. */
const DROPPED = new Set([1001, 1005, 1006, 1012]);
/** An internal error may be a server still starting up, but it ends a call that was running. */
const STARTING_UP = 1011;
/** The server heard nothing from this page for a while (a tunnel, no signal) and let go: also sent as 1011. */
const WENT_QUIET = "keepalive ping timeout";

function dropped({ code, reason }: Pick<CloseEvent, "code" | "reason">): boolean {
  return DROPPED.has(code) || (code === STARTING_UP && reason === WENT_QUIET);
}

export class CallReconnect {
  /** The server set up this call at least once. */
  private established = false;
  private trying = false;
  private since = 0;
  private tries = 0;
  private connectedAt = 0;
  private redialTimer: ReturnType<typeof setTimeout> | undefined;
  private deadline: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly host: { redial: () => void; giveUp: () => void }) {}

  get active(): boolean { return this.trying; }

  /** The server set up the call's session. True when that ended an outage. */
  connected(): boolean {
    if (this.established && !this.trying) return false;
    const back = this.trying;
    this.established = true;
    this.trying = false;
    this.connectedAt = Date.now();
    this.clearTimers();
    return back;
  }

  /** The connection closed. False when the call is over instead. */
  lost(event: Pick<CloseEvent, "code" | "reason">): boolean {
    if (!this.established || !(dropped(event) || (this.trying && event.code === STARTING_UP))) return false;
    const now = Date.now();
    if (!this.trying) {
      if (!this.tries || now - this.connectedAt >= SETTLED_MS) {
        this.since = now;
        this.tries = 0;
      }
      this.trying = true;
      this.deadline = setTimeout(() => {
        this.stop();
        this.host.giveUp();
      }, Math.max(0, this.since + RECONNECT_FOR_MS - now));
    }
    this.dialAgain();
    return true;
  }

  /** The current dial got no answer. */
  unanswered(): void {
    if (this.trying) this.dialAgain();
  }

  /** The call ended, or a new one starts. */
  stop(): void {
    this.established = false;
    this.trying = false;
    this.tries = 0;
    this.clearTimers();
  }

  private dialAgain(): void {
    clearTimeout(this.redialTimer);
    const pause = PAUSES_MS[Math.min(this.tries, PAUSES_MS.length - 1)]!;
    this.tries += 1;
    this.redialTimer = setTimeout(() => this.host.redial(), pause);
  }

  private clearTimers(): void {
    clearTimeout(this.redialTimer);
    clearTimeout(this.deadline);
  }
}
