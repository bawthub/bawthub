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
  /** Furthest point known to have been heard; kept up to date once detached. */
  heardSec: number;
  cut?: boolean;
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
