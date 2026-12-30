/**
 * TASK-3492: the one gate into the shared speech output. Every voice pane's
 * socket hands its turns here, and manual read-aloud asks here first, so two
 * bots' replies play one after another instead of over each other.
 *
 * Rules (design v3 on TASK-3491):
 *  - TASK-4681: the unit in line is a bubble, the text a bot writes between
 *    two tool calls. Bubbles play in the order their first audio arrived,
 *    across bots; the server says where each ends (bubbleEnd). A bubble is
 *    never cut or interleaved. Once it has played out the output goes to the
 *    next one, whether or not its turn is still open, and a turn with nothing
 *    to say never holds up one that has. Everything waiting buffers its raw
 *    Ogg pages, however many wait and however long (TASK-3855).
 *    MAX_TURN_BYTES only bounds the page's memory.
 *  - One decoder per socket, fed strictly in arrival order. A dropped turn's
 *    pages are still decoded, into a null sink, so the next turn on that
 *    socket keeps its Ogg continuity.
 *  - A turn is promoted only when every earlier turn on its socket has been
 *    fed and the bubble before it has drained. It plays only after its grant
 *    resolves; a grant landing after the turn was dropped is released at once.
 *  - Skip stops only the head (a server stop only while it is still
 *    arriving); Clear drops everything. Manual read-aloud clears the queue,
 *    and auto turns arriving while it holds the output are skipped. During a
 *    call, other bots' turns are skipped.
 *  - TASK-3788: a turn whose speech goes quiet while its bot still works
 *    (tools, thinking) is parked, not dropped: it gives up the output and
 *    holds nobody, and its next page puts it back in line. ARRIVAL_GAP_MS does
 *    this only for a bubble whose end never came. It ends with the
 *    turn (done, the next turn_start, or its socket closing) or a user stop.
 *  - TASK-4109: other windows on this computer have their own queue. A turn
 *    with sound to play waits here for this window's turn to speak (deps.turn)
 *    and gives it back after each bubble.
 *
 * The class is pure: sockets, decoders, the grant and the output are
 * injected, so the ordering rules are unit tested without audio.
 */
import type { PlaybackToken } from "../../nativeShell/playbackLock";
import type {
  SkipReason, ArbiterDeps, ArbiterTurnView, ArbiterTurnDetail, ArbiterSkip, ManualGrant, ManualHold, ArbiterState, Turn,
} from "./outputArbiterTypes";

/** Over half an hour of waiting speech at any bitrate the server sends. */
export const MAX_TURN_BYTES = 32 * 1024 * 1024;
/** TASK-3788: quiet this long, a bubble whose end never came gives the output up until it speaks again. */
export const ARRIVAL_GAP_MS = 20_000;
/** TASK-3561: the head may never hold the output forever. */
export const GRANT_TIMEOUT_MS = 15_000;
export const DRAIN_GRACE_MS = 8_000;
const SKIP_HISTORY = 10;
const ENDED_HISTORY = 200;
export const NULL_TAG = "null";

export class OutputArbiter {
  private turns: Turn[] = [];
  /** Which bot each live socket listens for. */
  private bound = new Map<string, string>();
  private skipped: ArbiterSkip[] = [];
  /** bot|turn of replies that played out or were stopped, newest last. */
  private ended = new Set<string>();
  private manual: ManualHold | null = null;
  /** TASK-3562: turns the server holds behind the one it is speaking, in order. */
  private pending: (ArbiterTurnView & { socketId: string; at: number })[] = [];
  /** Pending turns skipped or cleared before they started: dropped on start. */
  private skipAhead = new Map<string, SkipReason>();
  private generation = 0;
  private arrivals = 0;
  private resting = false;
  private inCallBot: string | null = null;
  private listeners = new Set<(s: ArbiterState) => void>();
  private snapshot: ArbiterState = { speaking: null, queued: [], skipped: this.skipped, manual: false };

  constructor(private deps: ArbiterDeps) {}

  /* ── Auto turns (socket frames) ─────────────────────────────────── */

  /** TASK-3561: [socketId] now listens for [botId]; only its turns are taken. */
  bindSocket(socketId: string, botId: string): void {
    if (this.bound.get(socketId) !== botId) this.socketGone(socketId);
    this.bound.set(socketId, botId);
  }

  turnStart(socketId: string, botId: string, turnId: string): void {
    // A frame from a socket that closed, or that now listens for another bot
    // (its pane switched), never queues: nothing plays for a bot off screen.
    const bound = this.bound.get(socketId);
    if (bound !== undefined && bound !== botId) return;
    this.resting = false;
    const key = `${socketId}|${turnId}`;
    this.unpend(key);
    if (this.find(key)) return;
    // The server speaks one turn at a time per socket: a new turn_start means
    // every earlier turn on it has sent its last page.
    for (const t of this.turns) if (t.socketId === socketId) t.complete = true;
    const now = this.deps.now();
    const turn: Turn = {
      key, socketId, botId, turnId, inCall: this.inCallBot === botId, pages: [], bubbles: [], bubbleCount: 0, fed: 0, unacked: 0, bytes: 0,
      complete: false, startedAt: now, lastArrival: now, grantAt: 0, firstFrameAt: null, played: 0, drainAt: null, phase: "waiting", tag: null, token: null,
    };
    this.turns.push(turn);
    // TASK-3561: a reply that already played out (or the user stopped) never
    // plays again, even when its turn_start comes back on a redialed socket.
    const ahead = this.skipAhead.get(key);
    this.skipAhead.delete(key);
    const reason = ahead ?? (this.ended.has(`${botId}|${turnId}`) ? "already_played" : this.admission(turn));
    if (reason) this.drop(turn, reason, true);
    this.pump();
  }

  /** TASK-3562: the server holds [turnId] behind the reply it is speaking, or
   * puts it back behind the user's own answer before it made a sound (TASK-4131). */
  turnPending(socketId: string, botId: string, turnId: string): void {
    const bound = this.bound.get(socketId);
    if (bound !== undefined && bound !== botId) return;
    const key = `${socketId}|${turnId}`;
    const started = this.find(key);
    if (started?.phase === "dropped" || started?.pages.length || this.pending.some((p) => p.key === key)) return;
    if (started) {
      if (started.phase === "playing") this.deps.release(started.token);
      started.phase = "dropped"; // a grant still on its way is given back
      this.turns = this.turns.filter((t) => t !== started);
    }
    this.pending.push({ key, botId, turnId, socketId, at: this.deps.now() });
    this.pump();
  }

  /** The server won't speak a turn it announced as pending (another page took it). */
  turnPendingEnd(socketId: string, turnId: string): void {
    const key = `${socketId}|${turnId}`;
    this.skipAhead.delete(key);
    if (this.unpend(key)) this.emit();
  }

  private unpend(key: string): boolean {
    const before = this.pending.length;
    this.pending = this.pending.filter((p) => p.key !== key);
    return this.pending.length !== before;
  }

  /** Skip pending turns matching [match] now; each is dropped when it starts. */
  private skipPending(match: (p: ArbiterTurnView) => boolean, reason: SkipReason): void {
    for (const p of this.pending.filter(match)) {
      this.skipAhead.set(p.key, reason);
      this.unpend(p.key);
      this.skipped = [{ key: p.key, botId: p.botId, turnId: p.turnId, reason, at: this.deps.now() }, ...this.skipped].slice(0, SKIP_HISTORY);
    }
  }

  audio(socketId: string, turnId: string, page: Uint8Array): void {
    const turn = this.find(`${socketId}|${turnId}`);
    if (!turn) {
      // A turn this queue no longer tracks (joined mid-stream, or already
      // ended here): its pages still keep the socket's decoder in step.
      if (!this.turns.some((t) => t.socketId === socketId)) this.deps.decode(socketId, NULL_TAG, page);
      return;
    }
    const now = this.deps.now();
    if (turn.phase === "parked") turn.phase = "waiting";
    const last = turn.bubbles.at(-1);
    const starts = turn.phase !== "dropped" && (!last || last.end !== null);
    if (starts) turn.bubbles.push({ seq: ++this.arrivals, nth: ++turn.bubbleCount, at: now, end: null });
    turn.pages.push(page);
    turn.bytes += page.byteLength;
    turn.lastArrival = now;
    if (turn.phase === "waiting" && turn.bytes > MAX_TURN_BYTES) this.drop(turn, "too_long", true);
    this.feed(turn);
    this.pump();
  }

  /** TASK-4681: every page of [turnId]'s current bubble has arrived. */
  bubbleEnd(socketId: string, turnId: string): void {
    const turn = this.find(`${socketId}|${turnId}`);
    const last = turn?.bubbles.at(-1);
    if (!turn || !last || last.end !== null) return;
    last.end = turn.pages.length;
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
    // Closed until it binds again ("" matches no bot).
    this.bound.set(socketId, "");
    this.pending = this.pending.filter((p) => p.socketId !== socketId);
    const head = this.head();
    if (head?.socketId === socketId && head.phase === "playing") this.flush();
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
      head.firstFrameAt ??= this.deps.now();
      head.played += frame.length;
      this.deps.play(frame, head.turnId);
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

  /** TASK-3562: stop one turn from the queue view; the head skips as above. */
  skipTurn(key: string): void {
    if (this.pending.some((p) => p.key === key)) {
      this.skipPending((p) => p.key === key, "skipped");
      this.emit();
      return;
    }
    const turn = this.find(key);
    if (!turn || turn.phase === "dropped") return;
    if (turn === this.head()) {
      this.skip();
      return;
    }
    this.drop(turn, "skipped", !turn.complete);
    this.pump();
  }

  /** Stop everything playing or waiting. */
  clear(reason: SkipReason = "cleared"): void {
    if (this.turns.some((t) => t.phase === "playing")) this.flush();
    for (const turn of [...this.turns]) if (turn.phase !== "dropped") this.drop(turn, reason, !turn.complete);
    this.skipPending(() => true, reason);
    this.pump();
  }

  /** Stop and forget [botId]'s turns (its pane was muted, or its Stop pressed). */
  mute(botId: string, reason: SkipReason = "muted"): void {
    const head = this.head();
    for (const turn of this.turns.filter((t) => t.botId === botId && t.phase !== "dropped")) {
      if (turn === head && turn.phase === "playing") this.flush();
      this.drop(turn, reason, !turn.complete);
    }
    this.skipPending((p) => p.botId === botId, reason);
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
      const lost = this.manual;
      this.manual = null;
      this.emit();
      // One still waiting for its grant learns from manualStart() instead.
      if (lost.token !== null) lost.onLost();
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

  /** TASK-4109: this window's turn to speak came. */
  turnCame(): void {
    this.pump();
  }

  /** TASK-4109: read-aloud started in another window: it clears this one too. */
  hushed(): void {
    const lost = this.manual;
    this.manual = null;
    this.clear("read_aloud");
    // One still waiting for its grant learns from manualStart() instead.
    if (lost && lost.token !== null) {
      this.deps.release(lost.token);
      lost.onLost();
    }
  }

  /* ── Manual read-aloud ──────────────────────────────────────────── */

  /**
   * Read-aloud wants the output. Clears the auto queue and stops any other
   * pane's read, then resolves with the grant once it is held; null when
   * refused or superseded (stay silent). [onLost] runs when another read or
   * page takes the output, so this one can stop.
   */
  async manualStart(onLost: () => void): Promise<ManualGrant | null> {
    const hold: ManualHold = { token: null, onLost };
    const previous = this.manual;
    this.manual = hold;
    this.clear("read_aloud");
    if (previous) {
      this.deps.release(previous.token);
      previous.onLost();
    }
    this.emit();
    const read = `read-aloud#${++this.generation}`;
    while (this.manual === hold && !this.deps.turn.take(read, { readAloud: true })) await this.deps.turn.changed();
    if (this.manual !== hold) return null;
    const token = await this.deps.acquire(null, { inCall: false });
    if (this.manual !== hold) {
      this.deps.release(token);
      return null;
    }
    if (token === null) {
      this.endManual(hold);
      return null;
    }
    hold.token = token;
    return { end: () => this.endManual(hold) };
  }

  private endManual(hold: ManualHold): void {
    if (this.manual !== hold) return;
    this.manual = null;
    this.deps.release(hold.token);
    this.emit();
    this.pump();
  }

  /**
   * A pane or read-aloud is finished with the output. It rests only when
   * nobody else has it or is next in line; each turn wakes it at its start.
   */
  rest(): void {
    if (this.head() || this.manual) return;
    this.resting = true;
    this.deps.suspendOutput();
  }

  /** The output rests and [turnId] is about to speak again: wake it. */
  needsWake(socketId: string, turnId: string): boolean {
    const turn = this.find(`${socketId}|${turnId}`);
    return this.resting && turn !== undefined && turn.phase !== "dropped";
  }

  /* ── Housekeeping ───────────────────────────────────────────────── */

  /** Called from the speaking tick: drains, waits and arrival gaps. */
  tick(): void {
    const now = this.deps.now();
    for (const turn of this.turns) {
      if (turn.phase !== "waiting" || turn.complete) continue;
      // TASK-3547/3788: no speech yet means it is queued at the speech server or
      // its bot is still working. It steps aside until its next page. One with
      // speech keeps its place, however long its bot has been quiet since.
      if (!turn.bubbles.length && now - Math.max(turn.startedAt, turn.grantAt) > ARRIVAL_GAP_MS) this.park(turn);
    }
    // TASK-3561: the head holds everyone else, so it gets the same bounds plus
    // two of its own: a grant that never lands, and a sink that never reports
    // drained (a suspended AudioContext in a background tab never does).
    const head = this.head();
    if (head?.phase === "granting" && now - head.grantAt > GRANT_TIMEOUT_MS) {
      this.drop(head, "stalled", !head.complete);
    } else if (head?.phase === "playing" && head.drainAt !== null) {
      if (now > Math.max(this.audibleEnd(head), head.drainAt) + DRAIN_GRACE_MS) this.bubbleOver(head, true);
    } else if (head?.phase === "playing" && !head.complete) {
      // Quiet counts from the end of what it had to say, so a backlog that
      // built up while it waited plays out first.
      if (now - Math.max(head.lastArrival, head.grantAt, this.audibleEnd(head)) > ARRIVAL_GAP_MS) {
        const flush = head.unacked > 0 || !this.outputDone();
        if (head.bubbles[0]?.end != null) this.bubbleOver(head, flush);
        else {
          if (flush) this.flush();
          this.park(head);
        }
      }
    }
    this.pump();
  }

  getState(): ArbiterState {
    return this.snapshot;
  }

  /** TASK-3562: current timing for a live turn, or null once it left. */
  detail(key: string): ArbiterTurnDetail | null {
    const turn = this.find(key);
    const held = turn ? null : this.pending.find((p) => p.key === key);
    if (held) return { phase: "waiting", startedAt: held.at, lastArrival: held.at, grantAt: 0, hasAudio: false, complete: false };
    if (!turn || turn.phase === "dropped" || turn.phase === "parked") return null;
    return {
      phase: turn.phase, startedAt: turn.bubbles[0]?.at ?? turn.startedAt, lastArrival: turn.lastArrival,
      grantAt: turn.grantAt, hasAudio: turn.bubbles.length > 0, complete: turn.complete,
    };
  }

  now(): number {
    return this.deps.now();
  }

  /**
   * TASK-3547: where [turnId] from [socketId] is in the queue, for the
   * playback report. "playing" only when it owns the output; "waiting:<bot>"
   * names the turn ahead of it; "parked" while its bot works without speaking;
   * "skipped:<reason>" once dropped.
   */
  phaseOf(socketId: string, turnId: string): string {
    const turn = this.find(`${socketId}|${turnId}`);
    if (!turn) {
      const skip = this.skipped.find((s) => s.key === `${socketId}|${turnId}`);
      return skip ? `skipped:${skip.reason}` : "untracked";
    }
    if (turn.phase === "dropped") {
      const skip = this.skipped.find((s) => s.key === turn.key);
      return skip ? `skipped:${skip.reason}` : "finished";
    }
    if (turn.phase === "waiting") {
      if (this.manual) return "waiting:read_aloud";
      const head = this.head();
      if (head === turn && turn.bubbles.length) return "waiting:other_window";
      return head && head !== turn ? `waiting:${head.botId}` : "waiting";
    }
    return turn.phase;
  }

  subscribe(listener: (s: ArbiterState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /* ── Internals ──────────────────────────────────────────────────── */

  private find(key: string): Turn | undefined {
    return this.turns.find((t) => t.key === key);
  }

  /** The turn that has the output, else the next in line. */
  private head(): Turn | undefined {
    return this.holder() ?? this.line()[0];
  }

  private holder(): Turn | undefined {
    return this.turns.find((t) => t.phase === "playing" || t.phase === "granting");
  }

  /** Waiting turns: those with speech in the order it arrived, then the silent ones. */
  private line(): Turn[] {
    const place = (t: Turn) => t.bubbles[0]?.seq ?? Infinity;
    return this.turns.filter((t) => t.phase === "waiting").sort((a, b) => (place(a) < place(b) ? -1 : place(a) > place(b) ? 1 : 0));
  }

  /** Someone else, here or in another window, may want the output. */
  private wanted(): boolean {
    return !!this.line()[0]?.bubbles.length || !this.deps.turn.alone();
  }

  /** Where [turn]'s current bubble ends, or null while that isn't known. */
  private endOf(turn: Turn): number | null {
    const bubble = turn.bubbles[0];
    return bubble ? bubble.end ?? (turn.complete ? turn.pages.length : null) : null;
  }

  private admission(turn: Turn): SkipReason | null {
    if (this.manual) return "read_aloud";
    if (this.inCallBot && this.inCallBot !== turn.botId) return "in_call";
    return null;
  }

  private audibleEnd(turn: Turn): number {
    const rate = this.deps.sampleRate?.() || 48_000;
    return turn.firstFrameAt !== null ? turn.firstFrameAt + (turn.played / rate) * 1000 : 0;
  }

  /** TASK-3788: [turn] has nothing to say for now: free the output, keep its voice. */
  private park(turn: Turn): void {
    if (turn.phase === "playing") this.deps.release(turn.token);
    turn.phase = "parked";
    turn.bubbles = [];
    turn.token = null;
    turn.tag = null;
    turn.unacked = 0;
  }

  /** The holder's bubble played out (or its drain timed out): next, please. */
  private bubbleOver(turn: Turn, flush: boolean): void {
    if (flush) this.flush();
    turn.bubbles.shift();
    this.startBubble(turn);
    if (turn.bubbles.length && this.wanted()) this.stepAside(turn);
  }

  private startBubble(turn: Turn): void {
    Object.assign(turn, { grantAt: this.deps.now(), firstFrameAt: null, played: 0, drainAt: null, unacked: 0 });
  }

  /** The holder gives the output up between bubbles. Its next one, if it is
   * here already, waits in line; with none it holds nobody. pump() then tells
   * the other windows once: which bubble is next here, or that none is. */
  private stepAside(turn: Turn): void {
    const others = !!this.line()[0]?.bubbles.length;
    const later = turn.bubbles;
    this.park(turn);
    if (later.length || !others) Object.assign(turn, { phase: "waiting", bubbles: later });
  }

  private drop(turn: Turn, reason: SkipReason, stopServer: boolean): void {
    if (turn.phase === "dropped") return;
    const wasHolding = turn.phase === "playing" || turn.phase === "granting";
    turn.phase = "dropped";
    turn.bubbles = [];
    turn.tag = null;
    turn.unacked = 0;
    if (wasHolding) this.deps.release(turn.token);
    turn.token = null;
    if (stopServer && !turn.complete) this.deps.sendStop(turn.socketId, turn.turnId);
    if (reason === "skipped" || reason === "muted" || reason === "already_played")this.markEnded(turn);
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
    const until = turn.phase === "playing" ? turn.bubbles[0]?.end ?? turn.pages.length : turn.pages.length;
    while (turn.fed < until) {
      if (tag !== NULL_TAG) turn.unacked++;
      turn.bytes -= turn.pages[turn.fed].byteLength;
      this.deps.decode(turn.socketId, tag, turn.pages[turn.fed++]);
    }
    if (turn.phase === "dropped") turn.pages = turn.pages.map(() => EMPTY);
  }

  private pump(): void {
    // A bubble gives the output up once fully fed and drained, a turn once it is done.
    let changed = true;
    while (changed) {
      changed = false;
      const held = this.holder();
      if (held && !held.bubbles.length) {
        if (held.complete) this.finishHead(held);
        else if (this.wanted()) this.stepAside(held);
      } else if (held?.phase === "playing") {
        this.feed(held);
        if (held.fed === this.endOf(held) && held.unacked === 0) {
          if (this.outputDone()) {
            this.bubbleOver(held, false);
            changed = true;
          } else held.drainAt ??= this.deps.now();
        }
      }
      for (const turn of this.turns) {
        // One that ended with nothing left to say had already said everything.
        if ((turn.phase === "parked" || turn.phase === "waiting") && turn.complete && !turn.bubbles.length) {
          turn.phase = "dropped";
          this.markEnded(turn);
        }
        if (turn.phase === "dropped") this.feed(turn);
      }
      const before = this.turns.length;
      this.turns = this.turns.filter((t, i) => !(t.phase === "dropped" && t.complete && t.fed === t.pages.length && this.socketClear(t, i)));
      if (this.turns.length !== before) changed = true;
    }
    const head = this.head();
    if (!this.manual) {
      if (!head || this.quiet(head) || (head.phase === "waiting" && !this.socketOrderReady(head))) this.deps.turn.leave();
      else if (this.ourTurn(head) && head.phase === "waiting") this.promote(head);
    }
    this.emit();
  }

  /** TASK-4109/4681: asks the computer's other windows for [turn]'s current bubble. */
  private ourTurn(turn: Turn): boolean {
    const bubble = turn.bubbles[0];
    const waited = () => (bubble ? this.deps.now() - bubble.at : 0);
    return this.deps.turn.take(`${turn.botId}|${turn.turnId}#${bubble?.nth ?? 0}`, { waited });
  }

  /** Next to play but with no sound yet: it doesn't hold the other windows up. */
  private quiet(turn: Turn): boolean {
    return turn.phase === "waiting" && !turn.bubbles.length && !turn.complete && !this.deps.turn.alone();
  }

  /** The head said everything: it leaves and frees the output. */
  private finishHead(head: Turn): void {
    this.deps.release(head.token);
    head.token = null;
    head.phase = "dropped";
    head.tag = null;
    this.markEnded(head);
  }

  private markEnded(turn: Turn): void {
    const id = `${turn.botId}|${turn.turnId}`;
    this.ended.delete(id);
    this.ended.add(id);
    if (this.ended.size > ENDED_HISTORY) this.ended.delete(this.ended.values().next().value as string);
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
    this.startBubble(turn);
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
    const speaking = head && (head.phase === "playing" || head.phase === "granting" || (!this.manual && this.quiet(head))) ? view(head) : null;
    const queued = [...this.line().filter((t) => t.key !== speaking?.key).map(view),
      ...this.pending.map(({ key, botId, turnId }) => ({ key, botId, turnId }))];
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
