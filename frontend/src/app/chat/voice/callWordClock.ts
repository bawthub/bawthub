/** TASK-3870: releases a call's words as their audio is heard. The server
 *  places each word (`at`, seconds) on the call's audio stream; what the
 *  speakers have played of that stream is what was decoded less what still
 *  waits in the player, so jitter, re-buffering after a gap and a slow
 *  headset all move the word with the voice. */

const MAX_OUTPUT_LATENCY_S = 1;
/** Slack for summed frame lengths. */
const SLACK_S = 5e-4;

interface Host {
  onWord: (text: string) => void;
  /** True from the reply's first heard word until its audio has played out. */
  onHeard?: (hearing: boolean) => void;
  /** TASK-4101: true while any of the reply's audio waits or plays, so false in
   *  a pause in the middle of it, when the bot has gone off to work. */
  onSpeaking?: (speaking: boolean) => void;
  /** Seconds from the audio graph to the ear (Bluetooth adds most of it). */
  outputLatency?: () => number;
}

export class CallWordClock {
  private words: { text: string; at: number }[] = [];
  private decoded = 0;
  /** Seconds decoded before the current connection's audio. */
  private streamStart = 0;
  private sentToPlayer = 0;
  private playedByPlayer = 0;
  private ended = false;
  private hearing = false;
  private speaking = false;
  /** Words were released whose reply has not been seen to play out. */
  private unfinished = false;
  private lastDue = 0;
  /** Waiting for the speaker's delay, oldest first. */
  private onOutput: { then: () => void; timer: ReturnType<typeof setTimeout> }[] = [];

  constructor(private readonly host: Host) {}

  /** A word of the reply. Without a place in the audio it shows at once. */
  add(text: string, at?: unknown): void {
    this.ended = false;
    this.words.push({ text, at: typeof at === "number" && Number.isFinite(at) ? this.streamStart + at : 0 });
    this.release();
  }

  /** TASK-4199: a new connection's audio follows on; the server counts it from zero. */
  newStream(): void {
    this.streamStart = this.decoded;
  }

  /** A decoded frame went to the player, or was `dropped` unplayed after a cut. */
  frame(seconds: number, dropped: boolean): void {
    this.decoded += seconds;
    if (!dropped) this.sentToPlayer += seconds;
    this.release();
    this.checkSpeaking();
  }

  /** Seconds the player has used up of everything sent to it. */
  played(seconds: number): void {
    this.playedByPlayer = seconds;
    this.release();
    this.checkSpeaking();
  }

  /** The reply's audio is all sent: words placed past its end show with it. */
  end(): void {
    this.ended = true;
    this.release();
  }

  /** The reply was cut off or replaced: words not yet heard never show. */
  clear(): void {
    this.words = [];
    this.ended = false;
    this.lastDue = 0;
    for (const o of this.onOutput) clearTimeout(o.timer);
    this.onOutput = [];
    this.unfinished = false;
    this.setHearing(false);
  }

  private setHearing(hearing: boolean): void {
    if (this.hearing === hearing) return;
    this.hearing = hearing;
    this.host.onHeard?.(hearing);
  }

  /** Seconds of audio sent to the player and not yet played. */
  private waiting(): number {
    return Math.max(this.sentToPlayer - this.playedByPlayer, 0);
  }

  private checkSpeaking(): void {
    const speaking = this.waiting() >= SLACK_S;
    if (speaking === this.speaking) return;
    this.speaking = speaking;
    this.host.onSpeaking?.(speaking);
  }

  private release(): void {
    if (!this.words.length && !(this.ended && this.unfinished)) return;
    const waiting = this.waiting();
    const playedOut = this.ended && waiting < SLACK_S;
    const heard = playedOut ? Infinity : this.decoded - waiting + SLACK_S;
    while (this.words.length && this.words[0]!.at <= heard) this.show(this.words.shift()!.text);
    if (playedOut) {
      this.unfinished = false;
      this.afterOutput(() => { if (this.ended) this.setHearing(false); });
    }
  }

  private show(text: string): void {
    this.unfinished = true;
    this.afterOutput(() => { this.setHearing(true); this.host.onWord(text); });
  }

  /** Runs `then` once what the player has just played reaches the ear. */
  private afterOutput(then: () => void): void {
    const raw = this.host.outputLatency?.() ?? 0;
    const latency = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), MAX_OUTPUT_LATENCY_S) : 0;
    const now = performance.now();
    // Never ahead of the word before it, even if the latency just dropped.
    this.lastDue = Math.max(this.lastDue, now + latency * 1000);
    if (this.lastDue <= now) { this.runOutput(this.onOutput.length); then(); return; }
    const timer = setTimeout(() => {
      this.runOutput(this.onOutput.findIndex((o) => o.timer === timer) + 1);
    }, this.lastDue - now);
    this.onOutput.push({ then, timer });
  }

  /** Runs the oldest `count` in order: timers due together can fire either way round. */
  private runOutput(count: number): void {
    for (const o of this.onOutput.splice(0, count)) { clearTimeout(o.timer); o.then(); }
  }
}
