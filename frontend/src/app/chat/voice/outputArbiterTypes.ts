/** What the speech queue (outputArbiter.ts) works with. */
import type { PlaybackToken } from "../../nativeShell/playbackLock";
import type { SpeechTurnGate } from "../../callWindows/speechTurn";

export type SkipReason = "too_long" | "stalled" | "read_aloud" | "in_call" | "refused" | "elsewhere" | "skipped" | "cleared" | "muted" | "already_played";

export interface ArbiterDeps {
  acquire: (turnId: string | null, opts: { inCall: boolean }) => Promise<PlaybackToken | null>;
  release: (token: PlaybackToken | null) => void;
  /** Turns with the other windows on this computer. */
  turn: Pick<SpeechTurnGate, "alone" | "take" | "changed" | "leave">;
  /** Ask the server to stop synthesizing [turnId] on [socketId]. */
  sendStop: (socketId: string, turnId: string) => void;
  /** Feed one Ogg page to [socketId]'s decoder; its PCM comes back tagged with [tag]. */
  decode: (socketId: string, tag: string, page: Uint8Array) => void;
  /** Drop everything queued on the shared output. */
  flushOutput: () => void;
  /** Pause the shared output and give the device's audio session back. */
  suspendOutput: () => void;
  /** Write one decoded frame to the shared output. */
  play: (frame: Float32Array, turnId: string) => void;
  /** True once everything written has actually played out (the sink's own
   * drain signal, not an enqueue-time buffer report). */
  sinkIdle: () => boolean;
  /** Output sample rate of decoded frames; defaults to 48 kHz. */
  sampleRate?: () => number;
  now: () => number;
}

export interface ArbiterTurnView { key: string; botId: string; turnId: string }
/** TASK-3562: one live turn's timing, read on demand for the queue view. */
export interface ArbiterTurnDetail {
  phase: "waiting" | "granting" | "playing";
  /** Times on deps.now()'s clock. */
  startedAt: number;
  lastArrival: number;
  grantAt: number;
  hasAudio: boolean;
  complete: boolean;
}
export interface ArbiterSkip extends ArbiterTurnView { reason: SkipReason; at: number }
/** Read-aloud's hold on the output. */
export interface ManualGrant {
  /** Gives it back; does nothing once another read or page has it. */
  end: () => void;
}

export interface ManualHold { token: PlaybackToken | null; onLost: () => void }

export interface ArbiterState {
  speaking: ArbiterTurnView | null;
  queued: ArbiterTurnView[];
  /** Most recent first, bounded. */
  skipped: ArbiterSkip[];
  manual: boolean;
}

export interface Bubble {
  /** Its place in line: the order its first page arrived in. */
  seq: number;
  /** Which of its turn's bubbles it is, from 1: the same one in every window reading the turn. */
  nth: number;
  at: number;
  /** Count of the turn's pages up to its end; null while it is still arriving. */
  end: number | null;
}

export interface Turn extends ArbiterTurnView {
  socketId: string;
  inCall: boolean;
  pages: Uint8Array[];
  /** Bubbles not yet played out, oldest first; the first is the one playing. */
  bubbles: Bubble[];
  /** How many bubbles it has had so far. */
  bubbleCount: number;
  /** Pages handed to the decoder so far. */
  fed: number;
  /** Pages fed under the playing tag that the decoder has not acknowledged yet. */
  unacked: number;
  /** Held here, not yet handed to the decoder. */
  bytes: number;
  complete: boolean;
  startedAt: number;
  lastArrival: number;
  /** When the current bubble got the output (or its grant was asked for) /
   * its first frame went out. */
  grantAt: number;
  firstFrameAt: number | null;
  /** Samples written to the output for this bubble. */
  played: number;
  /** When it finished feeding and began waiting on the sink to drain. */
  drainAt: number | null;
  phase: "waiting" | "granting" | "playing" | "parked" | "dropped";
  /** PCM tag while it plays; frames with any other tag are dropped. */
  tag: string | null;
  token: PlaybackToken | null;
}
