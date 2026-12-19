/**
 * TASK-3492: the one gate into the shared speech output. Every voice pane's
 * socket hands its turns here, and manual read-aloud asks here first, so two
 * bots' replies play one after another instead of over each other.
 *
 * Rules (design v3 on TASK-3491):
 *  - FIFO by turn_start. The head plays; the next turn buffers its raw Ogg
 *    pages. At most two auto turns are live at once; a third is stopped on
 *    the server at turn_start and shown as skipped.
 *  - One decoder per socket, fed strictly in arrival order. A dropped turn's
 *    pages are still decoded, into a null sink, so the next turn on that
 *    socket keeps its Ogg continuity.
 *  - A turn is promoted only when every earlier turn on its socket has been
 *    fed and the previous head has drained. It plays only after its grant
 *    resolves; a grant landing after the turn was dropped is released at once.
 *  - Skip stops only the head (a server stop only while it is still
 *    arriving); Clear drops everything. Manual read-aloud clears the queue,
 *    and auto turns arriving while it holds the output are skipped. During a
 *    call, other bots' turns are skipped.
 *
 * The class is pure: sockets, decoders, the grant and the output are
 * injected, so the ordering rules are unit tested without audio.
 */
import type { PlaybackToken } from "../../nativeShell/playbackLock";

export type SkipReason = "queue_full" | "too_long" | "waited_too_long" | "stalled" | "read_aloud" | "in_call" | "refused" | "elsewhere" | "skipped" | "cleared" | "muted";

export interface ArbiterDeps {
  acquire: (turnId: string | null, opts: { inCall: boolean }) => Promise<PlaybackToken | null>;
  release: (token: PlaybackToken | null) => void;
  /** Ask the server to stop synthesizing [turnId] on [socketId]. */
  sendStop: (socketId: string, turnId: string) => void;
  /** Feed one Ogg page to [socketId]'s decoder; its PCM comes back tagged with [tag]. */
  decode: (socketId: string, tag: string, page: Uint8Array) => void;
  /** Drop everything queued on the shared output. */
  flushOutput: () => void;
  /** Write one decoded frame to the shared output. */
  play: (frame: Float32Array) => void;
  /** True once everything written has actually played out (the sink's own
   * drain signal, not an enqueue-time buffer report). */
  sinkIdle: () => boolean;
  now: () => number;
}

export interface ArbiterTurnView { key: string; botId: string; turnId: string }
export interface ArbiterSkip extends ArbiterTurnView { reason: SkipReason; at: number }
export interface ArbiterState {
  speaking: ArbiterTurnView | null;
  queued: ArbiterTurnView[];
  /** Most recent first, bounded. */
  skipped: ArbiterSkip[];
  manual: boolean;
}

interface Turn extends ArbiterTurnView {
  socketId: string;
  inCall: boolean;
  pages: Uint8Array[];
  /** Pages handed to the decoder so far. */
  fed: number;
  /** Pages fed under the playing tag that the decoder has not acknowledged yet. */
  unacked: number;
  bytes: number;
  audioSeconds: number;
  complete: boolean;
  startedAt: number;
  lastArrival: number;
  phase: "waiting" | "granting" | "playing" | "dropped";
  /** PCM tag while it plays; frames with any other tag are dropped. */
  tag: string | null;
  token: PlaybackToken | null;
}

export const MAX_LIVE_AUTO_TURNS = 2;
export const MAX_TURN_BYTES = 4 * 1024 * 1024;
export const MAX_TURN_AUDIO_S = 180;
export const MAX_WAIT_MS = 120_000;
export const ARRIVAL_GAP_MS = 20_000;
const SKIP_HISTORY = 10;
export const NULL_TAG = "null";

export class OutputArbiter {
  private turns: Turn[] = [];
  private skipped: ArbiterSkip[] = [];
  private manual: { token: PlaybackToken | null; seq: number } | null = null;
  private manualSeq = 0;
  private generation = 0;
  private inCallBot: string | null = null;
  private listeners = new Set<(s: ArbiterState) => void>();
  private snapshot: ArbiterState = { speaking: null, queued: [], skipped: [], manual: false };

  constructor(private deps: ArbiterDeps) {}

  /* ── Auto turns (socket frames) ─────────────────────────────────── */

  turnStart(socketId: string, botId: string, turnId: string): void {
    const key = `${socketId}|${turnId}`;
    if (this.find(key)) return;
    // The server speaks one turn at a time per socket: a new turn_start means
    // every earlier turn on it has sent its last page.
    for (const t of this.turns) if (t.socketId === socketId) t.complete = true;
    const now = this.deps.now();
    const turn: Turn = {
      key, socketId, botId, turnId, inCall: this.inCallBot === botId, pages: [], fed: 0, unacked: 0, bytes: 0, audioSeconds: 0,
      complete: false, startedAt: now, lastArrival: now, phase: "waiting", tag: null, token: null,
    };
    this.turns.push(turn);
    const reason = this.admission(turn);
    if (reason) this.drop(turn, reason, true);
    this.pump();
  }

  audio(socketId: string, turnId: string, page: Uint8Array, audioSeconds?: number): void {
    const turn = this.find(`${socketId}|${turnId}`);
    if (!turn) {
      // A turn this queue no longer tracks (joined mid-stream, or already
      // ended here): its pages still keep the socket's decoder in step.
      if (!this.turns.some((t) => t.socketId === socketId)) this.deps.decode(socketId, NULL_TAG, page);
      return;
    }
    turn.pages.push(page);
    turn.bytes += page.byteLength;
    turn.lastArrival = this.deps.now();
    if (typeof audioSeconds === "number") turn.audioSeconds = Math.max(turn.audioSeconds, audioSeconds);
    if (turn.phase === "waiting" && (turn.bytes > MAX_TURN_BYTES || turn.audioSeconds > MAX_TURN_AUDIO_S)) {
      this.drop(turn, "too_long", true);
    }
    this.feed(turn);
    this.pump();
  }

  done(socketId: string, turnId: string): void {
    const turn = this.find(`${socketId}|${turnId}`);
    if (!turn) return;
    turn.complete = true;
    this.pump();
  }

  /** A socket closed or its pane went away: its turns end. */
  socketGone(socketId: string): void {
    for (const turn of this.turns.filter((t) => t.socketId === socketId)) {
      turn.complete = true;
      if (turn.phase !== "dropped") this.drop(turn, "cleared", false);
    }
    this.turns = this.turns.filter((t) => t.socketId !== socketId);
    this.pump();
  }

  /** Decoded PCM from a socket's decoder. */
  frame(tag: string, frame: Float32Array): void {
    if (tag === NULL_TAG) return;
    const head = this.head();
    if (head && head.phase === "playing" && head.tag === tag) {
      this.deps.play(frame);
    }
  }

  /** The decoder finished one page fed under [tag]; all its PCM has been passed to frame(). */
  decoded(tag: string): void {
    if (tag === NULL_TAG) return;
    const head = this.head();
    if (!head || head.tag !== tag || head.unacked === 0) return;
    head.unacked--;
    if (head.unacked === 0) this.pump();
  }

  /* ── User controls ──────────────────────────────────────────────── */

  /** Stop the turn playing now; the next one plays. */
  skip(): void {
    const head = this.head();
    if (!head) return;
    this.flush();
    this.drop(head, "skipped", !head.complete);
    this.pump();
  }

  /** Stop everything playing or waiting. */
  clear(reason: SkipReason = "cleared"): void {
    if (this.turns.some((t) => t.phase === "playing")) this.flush();
    for (const turn of [...this.turns]) if (turn.phase !== "dropped") this.drop(turn, reason, !turn.complete);
    this.pump();
  }

  /** Stop and forget [botId]'s turns (its pane was muted, or its Stop pressed). */
  mute(botId: string, reason: SkipReason = "muted"): void {
    const head = this.head();
    for (const turn of this.turns.filter((t) => t.botId === botId && t.phase !== "dropped")) {
      if (turn === head && turn.phase === "playing") this.flush();
      this.drop(turn, reason, !turn.complete);
    }
    this.pump();
  }

  /** The call's bot, or null when no call is on. A call start clears the queue. */
  setCall(botId: string | null): void {
    if (botId && botId !== this.inCallBot) this.clear("in_call");
    this.inCallBot = botId;
  }

  /** The phone app took the output (or Stop was pressed on another page). */
  revoked(token: PlaybackToken | null): void {
    if (this.manual && (token === null || this.manual.token === token)) {
      this.manual = null;
      this.emit();
    }
    const head = this.head();
    // A head still waiting on its grant has no token yet: a page-wide
    // revocation voids it, and the late grant is released when it lands.
    if (head && head.phase === "granting" && token === null) {
      this.drop(head, "elsewhere", !head.complete);
    } else if (head && head.phase === "playing" && (token === null || head.token === token)) {
      head.token = null;
      this.flush();
      this.drop(head, "elsewhere", !head.complete);
    }
    this.pump();
  }

  /* ── Manual read-aloud ──────────────────────────────────────────── */

  /**
   * Read-aloud wants the output. Clears the auto queue, then resolves true
   * once the grant is held; false when refused or superseded (stay silent).
   */
  async manualStart(): Promise<boolean> {
    const seq = ++this.manualSeq;
    this.clear("read_aloud");
    this.manual = { token: null, seq };
    this.emit();
    const token = await this.deps.acquire(null, { inCall: false });
    if (!this.manual || this.manual.seq !== seq) {
      this.deps.release(token);
      return false;
    }
    if (token === null) {
      this.manual = null;
      this.emit();
      this.pump();
      return false;
    }
    this.manual.token = token;
    return true;
  }

  manualEnd(): void {
    const manual = this.manual;
    this.manualSeq++;
    this.manual = null;
    if (manual) this.deps.release(manual.token);
    this.emit();
    this.pump();
  }

  /* ── Housekeeping ───────────────────────────────────────────────── */

  /** Called from the speaking tick: drains, waits and arrival gaps. */
  tick(): void {
    const now = this.deps.now();
    for (const turn of this.turns) {
      if (turn.phase !== "waiting" || turn.complete) continue;
      if (now - turn.startedAt > MAX_WAIT_MS) this.drop(turn, "waited_too_long", true);
      else if (now - turn.lastArrival > ARRIVAL_GAP_MS) this.drop(turn, "stalled", true);
    }
    this.pump();
  }

  getState(): ArbiterState {
    return this.snapshot;
  }

  subscribe(listener: (s: ArbiterState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /* ── Internals ──────────────────────────────────────────────────── */

  private find(key: string): Turn | undefined {
    return this.turns.find((t) => t.key === key);
  }

  private head(): Turn | undefined {
    return this.turns.find((t) => t.phase !== "dropped");
  }

  private admission(turn: Turn): SkipReason | null {
    if (this.manual) return "read_aloud";
    if (this.inCallBot && this.inCallBot !== turn.botId) return "in_call";
    const live = this.turns.filter((t) => t.phase !== "dropped" && !t.complete);
    return live.length > MAX_LIVE_AUTO_TURNS ? "queue_full" : null;
  }

  private drop(turn: Turn, reason: SkipReason, stopServer: boolean): void {
    if (turn.phase === "dropped") return;
    const wasHolding = turn.phase === "playing" || turn.phase === "granting";
    turn.phase = "dropped";
    turn.tag = null;
    turn.unacked = 0;
    if (wasHolding) this.deps.release(turn.token);
    turn.token = null;
    if (stopServer && !turn.complete) this.deps.sendStop(turn.socketId, turn.turnId);
    this.skipped = [{ key: turn.key, botId: turn.botId, turnId: turn.turnId, reason, at: this.deps.now() }, ...this.skipped].slice(0, SKIP_HISTORY);
    // Its pages still go through the decoder so the socket's stream stays whole.
    this.feed(turn);
  }

  /** Hand a turn's pending pages to its socket's decoder, when its socket order allows. */
  private feed(turn: Turn): void {
    if (turn.phase !== "dropped" && turn.phase !== "playing") return;
    const earlier = this.turns.slice(0, this.turns.indexOf(turn)).filter((t) => t.socketId === turn.socketId);
    if (earlier.some((t) => !(t.complete && t.fed === t.pages.length))) return;
    const tag = turn.phase === "playing" && turn.tag ? turn.tag : NULL_TAG;
    while (turn.fed < turn.pages.length) {
      if (tag !== NULL_TAG) turn.unacked++;
      this.deps.decode(turn.socketId, tag, turn.pages[turn.fed++]);
    }
    if (turn.phase === "dropped") turn.pages = turn.pages.map(() => EMPTY);
  }

  private pump(): void {
    // Finished turns leave once fully fed: a played one after its output drained.
    let changed = true;
    while (changed) {
      changed = false;
      const head = this.head();
      if (head?.phase === "playing" && head.complete && head.fed === head.pages.length && head.unacked === 0 && this.outputDone()) {
        this.deps.release(head.token);
        head.token = null;
        head.phase = "dropped";
        head.tag = null;
        changed = true;
      }
      for (const turn of this.turns) if (turn.phase === "dropped") this.feed(turn);
      const before = this.turns.length;
      this.turns = this.turns.filter((t, i) => !(t.phase === "dropped" && t.complete && t.fed === t.pages.length && this.socketClear(t, i)));
      if (this.turns.length !== before) changed = true;
    }
    const head = this.head();
    if (head?.phase === "waiting" && !this.manual && this.socketOrderReady(head)) this.promote(head);
    this.emit();
  }

  private outputDone(): boolean {
    return this.deps.sinkIdle();
  }

  private flush(): void {
    this.deps.flushOutput();
  }

  private socketClear(turn: Turn, index: number): boolean {
    return !this.turns.slice(0, index).some((t) => t.socketId === turn.socketId);
  }

  private socketOrderReady(turn: Turn): boolean {
    const earlier = this.turns.slice(0, this.turns.indexOf(turn)).filter((t) => t.socketId === turn.socketId);
    return earlier.every((t) => t.complete && t.fed === t.pages.length);
  }

  private promote(turn: Turn): void {
    turn.phase = "granting";
    const gen = ++this.generation;
    const tag = `${turn.key}#${gen}`;
    turn.tag = tag;
    void this.deps.acquire(turn.turnId, { inCall: turn.inCall }).then((token) => {
      if (turn.phase !== "granting" || turn.tag !== tag) {
        this.deps.release(token);
        return;
      }
      if (token === null) {
        this.drop(turn, "refused", !turn.complete);
        this.pump();
        return;
      }
      turn.token = token;
      turn.phase = "playing";
      this.feed(turn);
      this.pump();
    });
    this.emit();
  }

  private emit(): void {
    const head = this.head();
    const view = (t: Turn): ArbiterTurnView => ({ key: t.key, botId: t.botId, turnId: t.turnId });
    const speaking = head && (head.phase === "playing" || head.phase === "granting") ? view(head) : null;
    const queued = this.turns.filter((t) => t.phase === "waiting").map(view);
    const next: ArbiterState = { speaking, queued, skipped: this.skipped, manual: this.manual !== null };
    if (sameState(next, this.snapshot)) return;
    this.snapshot = next;
    for (const listener of [...this.listeners]) listener(next);
  }
}

const EMPTY = new Uint8Array(0);

function sameState(a: ArbiterState, b: ArbiterState): boolean {
  return a.manual === b.manual && a.speaking?.key === b.speaking?.key && a.skipped === b.skipped
    && a.queued.length === b.queued.length && a.queued.every((t, i) => t.key === b.queued[i].key);
}
