import type { SpokenWord } from "../spokenWords";
import { spokenTurn, type ReplySpeech } from "./replySpeech";

/** A read that leaves out what the reply said earlier (TASK-4750). */
export interface SpokenFrom {
  /** Which of the reply's bubbles, and which word in it. */
  bubble: number;
  word: number;
  /** Picked in the text, so it isn't what the speaker reads next time. */
  picked?: boolean;
}

/** One spoken reply's speech, captured in this tab as it arrives. */
export interface LiveCapture {
  turnId: string | null;
  chunks: Int16Array[];
  samples: number;
  sampleRate: number;
  complete: boolean;
  detached: boolean;
  /** A bubble's Read aloud (TASK-3050). */
  bubble?: boolean;
  /** Read aloud while the reply was still being written, so not all of it. */
  partText?: boolean;
  /** Where in the reply's text this read began; unset for one from the top. */
  from?: SpokenFrom;
  /** A bubble's word times; a turn's are found by its id (`spokenTurn`). */
  speech?: ReplySpeech;
  /** Stopped before it played out. */
  cut?: boolean;
}

export interface ReplyAudio {
  /** Seconds heard so far. */
  position: number;
  /** Seconds of audio that exist: nothing past it can be played yet. */
  arrived: number;
  /** The whole reply's length, once its last audio is here. */
  duration: number | null;
  words: readonly SpokenWord[];
  /** Where in the reply's text this audio begins, when not at the top. */
  from?: SpokenFrom;
  /** Seconds into the audio the read started at. */
  began: number;
}

/** What of a clip can be played, and its words. */
export function captured(c: LiveCapture): Omit<ReplyAudio, "position" | "began"> {
  const speech = speechOf(c);
  const arrived = c.samples / c.sampleRate;
  return { arrived, duration: c.complete || speech?.done ? arrived : null, words: speech?.words ?? [], from: c.from };
}

export function speechOf(c: LiveCapture): ReplySpeech | undefined {
  return c.speech ?? (c.turnId ? spokenTurn(c.turnId) : undefined);
}

/** WAV (16-bit mono) of the samples captured so far. */
export function encodeCapturedWav(chunks: readonly Int16Array[], samples: number, sampleRate: number): ArrayBuffer {
  const buf = new ArrayBuffer(44 + samples * 2);
  const v = new DataView(buf);
  const str = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + samples * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, samples * 2, true);
  const out = new Int16Array(buf, 44, samples);
  let o = 0;
  for (const ch of chunks) {
    const n = Math.min(ch.length, samples - o);
    out.set(n === ch.length ? ch : ch.subarray(0, n), o);
    o += n;
    if (o >= samples) break;
  }
  return buf;
}

export function toPcm16(frame: Float32Array): Int16Array {
  const pcm = new Int16Array(frame.length);
  for (let i = 0; i < frame.length; i++) {
    const v = Math.max(-1, Math.min(1, frame[i]));
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return pcm;
}
