/**
 * One process-wide tee for the bot's decoded speech (TASK-2825).
 *
 * While a live avatar session's data channel is open, every decoded TTS frame
 * goes to the avatar service instead of the local speakers; the service sends
 * the same audio back on its WebRTC track, in sync with the face. When no
 * session is open, `push` returns false and local playback is untouched, so a
 * failed or absent avatar never silences the bot.
 */

export const AVATAR_SAMPLE_RATE = 24_000;

type Channel = Pick<RTCDataChannel, "readyState" | "send" | "bufferedAmount">;

let channel: Channel | null = null;
let ready = false;
/** Fractional read position carried between frames so resampling is seamless. */
let phase = 0;
let lastSampleRate = 0;
let pendingEnd: ReturnType<typeof setTimeout> | null = null;
/** Above this the browser is far ahead of the avatar; local audio takes over. */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
const END_AFTER_SILENCE_MS = 400;
/** Clock time the speech sent so far finishes on the avatar (it plays in real time). */
let playEndsAt = 0;

/** TASK-3492: the avatar still has speech of ours to play. It gives no drain
 * signal, so this follows the real-time length of what was sent. */
export function avatarSpeechBusy(): boolean {
  return performance.now() < playEndsAt;
}

/** Seconds of the speech sent that the avatar has yet to play (TASK-3870). */
export function avatarSpeechPending(): number {
  return Math.max(0, playEndsAt - performance.now()) / 1000;
}

/** Attach (or detach with null) the session's speech channel. `isReady` gates muting. */
export function attachAvatarChannel(next: Channel | null, isReady = false): void {
  channel = next;
  ready = isReady;
  phase = 0;
}

export function setAvatarReady(isReady: boolean): void {
  ready = isReady;
}

export function avatarSinkActive(): boolean {
  return Boolean(channel && ready && channel.readyState === "open" && channel.bufferedAmount < MAX_BUFFERED_BYTES);
}

/** Float32 PCM at `sampleRate` -> little-endian int16 at 24 kHz (linear interpolation). */
export function toPcm16At24k(frame: Float32Array, sampleRate: number, startPhase = 0): { pcm: ArrayBuffer; phase: number } {
  const step = sampleRate / AVATAR_SAMPLE_RATE;
  const out: number[] = [];
  let pos = startPhase;
  while (pos < frame.length - 1 || (step === 1 && pos < frame.length)) {
    const i = Math.floor(pos);
    const frac = pos - i;
    const a = frame[i];
    const b = i + 1 < frame.length ? frame[i + 1] : a;
    out.push(a + (b - a) * frac);
    pos += step;
  }
  const view = new DataView(new ArrayBuffer(out.length * 2));
  out.forEach((v, idx) => view.setInt16(idx * 2, Math.max(-1, Math.min(1, v)) * 0x7fff, true));
  return { pcm: view.buffer, phase: pos - frame.length };
}

/**
 * Offer one decoded frame. Returns true when the avatar took it (the caller
 * must then NOT play it locally), false when local playback should continue.
 */
export function pushAvatarSpeech(frame: Float32Array, sampleRate: number): boolean {
  if (!avatarSinkActive() || !channel) return false;
  if (sampleRate !== lastSampleRate) { phase = 0; lastSampleRate = sampleRate; }
  const { pcm, phase: next } = toPcm16At24k(frame, sampleRate, phase);
  phase = next;
  try {
    channel.send(pcm);
  } catch {
    return false;
  }
  const now = performance.now();
  playEndsAt = Math.max(playEndsAt, now) + (frame.length / sampleRate) * 1000;
  if (pendingEnd) clearTimeout(pendingEnd);
  pendingEnd = setTimeout(() => { pendingEnd = null; sendControl("end"); }, END_AFTER_SILENCE_MS);
  return true;
}

/** Barge-in / stop: drop whatever the avatar has buffered. */
export function interruptAvatarSpeech(): void {
  playEndsAt = 0;
  if (pendingEnd) { clearTimeout(pendingEnd); pendingEnd = null; }
  sendControl("interrupt");
}

function sendControl(t: "end" | "interrupt"): void {
  if (!channel || channel.readyState !== "open") return;
  try { channel.send(JSON.stringify({ t })); } catch { /* channel closing */ }
}
