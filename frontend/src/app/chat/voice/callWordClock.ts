/** TASK-3870: releases a call's words as their audio is heard. The server
 *  places each word (`at`, seconds) on the call's audio stream; what the
 *  speakers have played of that stream is what was decoded less what still
 *  waits in the player, so jitter, re-buffering after a gap and a slow
 *  headset all move the word with the voice. */

const MAX_OUTPUT_LATENCY_S = 1;
/** Slack for summed frame lengths. */
const SLACK_S = 5e-4;

interface Host<Line> {
  /** `line` is what the word was added with. */
  onWord: (text: string, line?: Line) => void;
  /** True from the reply's first heard word until its audio has played out. */
  onHeard?: (hearing: boolean) => void;
  /** TASK-4101: true while any of the reply's audio waits or plays, so false in
   *  a pause in the middle of it, when the bot has gone off to work. */
  onSpeaking?: (speaking: boolean) => void;
  /** Seconds from the audio graph to the ear (Bluetooth adds most of it). */
  outputLatency?: () => number;
}

export class CallWordClock<Line = never> {
  private words: { text: string; at: number; line?: Line }[] = [];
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
  /** The current reply's words, by their place in the audio if they have one;
   *  null once it was cut off. */
  private reply: { count: number; at: number | null; end: number }[] | null = [];
  private allSent = false;
  /** Waiting for the speaker's delay, oldest first. */
  private onOutput: { then: () => void; timer: ReturnType<typeof setTimeout> }[] = [];

  constructor(private readonly host: Host<Line>) {}

  /** A word of the reply. Without a place in the audio it shows at once. */
  add(text: string, at?: unknown, end?: unknown, line?: Line): void {
    this.ended = false;
    const place = (s: unknown) => (typeof s === "number" && Number.isFinite(s) ? this.streamStart + s : null);
    const start = place(at);
    this.words.push({ text, at: start ?? 0, line });
    this.reply?.push({ count: text.match(/\S+/g)?.length ?? 0, at: start, end: place(end) ?? start ?? 0 });
    this.release();
  }

  /** TASK-4301: how many of the reply's words are heard even if nothing more
   *  arrives: audio already here still plays. A word cut partway is not heard:
   *  saying it again beats losing it. Null for a reply that was cut off. */
  heardWords(): number | null {
    if (!this.reply) return null;
    const arrived = (w: { at: number | null; end: number }) => w.at === null || (w.at < this.decoded && w.end <= this.decoded + SLACK_S);
    return this.reply.reduce((sum, w) => sum + (this.allSent || arrived(w) ? w.count : 0), 0);
  }

  /** The next question about heard words is about a reply this page never got. */
  forgetHeard(): void {
    this.reply = [];
    this.allSent = false;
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

  /** The reply's audio is all sent, or no more of it comes because the
   *  connection `dropped`: words placed past its end show with it. */
  end(dropped = false): void {
    this.ended = true;
    if (!dropped) this.allSent = true;
    this.release();
  }

  /** The caller cut the reply off: it stays unsaid. */
  cut(): void {
    this.clear();
    this.reply = null;
  }

  /** The reply was replaced: words not yet heard never show. */
  clear(): void {
    this.forgetHeard();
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
    while (this.words.length && this.words[0]!.at <= heard) this.show(this.words.shift()!);
    if (playedOut) {
      this.unfinished = false;
      this.afterOutput(() => { if (this.ended) this.setHearing(false); });
    }
  }

  private show({ text, line }: { text: string; line?: Line }): void {
    this.unfinished = true;
    this.afterOutput(() => { this.setHearing(true); this.host.onWord(text, line); });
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
