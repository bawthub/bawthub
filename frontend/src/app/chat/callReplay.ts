/**
 * TASK-2863: replay the bot's last spoken reply during a call.
 *
 * Call replies are not saved on the server, so the call's decoded speech is
 * kept in this tab as it plays (one reply at a time, newest wins) and replayed
 * from a local WAV on demand, with play/pause and seeking. A new reply
 * starting, or the call ending, stops the replay.
 */
import { followSpeaker } from "../audioDevices";
import { create } from "zustand";
import { encodeCapturedWav } from "./responseAudio/capturedWav";
import { LIVE_CAPTURE_MAX_SEC } from "./responseAudio/responseAudioStore";

interface CallReplayState {
  /** Seconds of the last reply held for replay (0 = nothing to replay). */
  availableSec: number;
  /** The replay bar is showing. */
  open: boolean;
  playing: boolean;
  positionSec: number;
  durationSec: number;
}

export const useCallReplay = create<CallReplayState>(() => ({
  availableSec: 0,
  open: false,
  playing: false,
  positionSec: 0,
  durationSec: 0,
}));

interface Capture { chunks: Int16Array[]; samples: number; sampleRate: number }
let capture: Capture | null = null;
/** The next decoded frame starts a new reply. */
let startNew = true;
let element: HTMLAudioElement | null = null;
let blobUrl: string | null = null;
let blobSamples = 0;
let volume = 1;

const patch = (p: Partial<CallReplayState>) => useCallReplay.setState(p);

/** A new reply is on its way: stop any replay; its first frame replaces the held one. */
export function callReplyStarted(): void {
  startNew = true;
  closeCallReplay();
}

/** Frame tap on the call's decoded speech. */
export function captureCallReplyFrame(frame: Float32Array, sampleRate: number): void {
  if (startNew || !capture || capture.sampleRate !== sampleRate) {
    startNew = false;
    capture = { chunks: [], samples: 0, sampleRate };
  }
  const c = capture;
  if (c.samples >= LIVE_CAPTURE_MAX_SEC * sampleRate) return;
  const pcm = new Int16Array(frame.length);
  for (let i = 0; i < frame.length; i++) {
    const v = Math.max(-1, Math.min(1, frame[i]));
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  c.chunks.push(pcm);
  c.samples += pcm.length;
  const sec = Math.floor((c.samples / sampleRate) * 10) / 10;
  if (sec !== useCallReplay.getState().availableSec) patch({ availableSec: sec });
}

function ensureElement(): HTMLAudioElement {
  if (element) return element;
  const el = new Audio();
  followSpeaker(el);
  el.volume = volume;
  const sync = () => patch({
    positionSec: el.currentTime || 0,
    durationSec: Number.isFinite(el.duration) ? el.duration : 0,
  });
  el.addEventListener("timeupdate", sync);
  el.addEventListener("loadedmetadata", sync);
  el.addEventListener("seeked", sync);
  el.addEventListener("play", () => patch({ playing: true }));
  el.addEventListener("pause", () => patch({ playing: false }));
  el.addEventListener("ended", () => patch({ playing: false }));
  element = el;
  return el;
}

/** Load the held reply into the element when it changed since the last load. */
function load(el: HTMLAudioElement): boolean {
  const c = capture;
  if (!c || !c.samples) return false;
  if (blobUrl && blobSamples === c.samples) return true;
  if (blobUrl) URL.revokeObjectURL(blobUrl);
  blobSamples = c.samples;
  blobUrl = URL.createObjectURL(new Blob([encodeCapturedWav(c.chunks, c.samples, c.sampleRate)], { type: "audio/wav" }));
  el.src = blobUrl;
  patch({ positionSec: 0, durationSec: c.samples / c.sampleRate });
  return true;
}

export function playCallReplay(): void {
  const el = ensureElement();
  if (!load(el)) return;
  patch({ open: true });
  if (el.ended || (el.duration && el.currentTime >= el.duration)) el.currentTime = 0;
  void el.play().catch(() => patch({ playing: false }));
}

export function pauseCallReplay(): void {
  element?.pause();
}

export function seekCallReplay(seconds: number): void {
  const el = element;
  if (!el || !blobUrl) return;
  el.currentTime = Math.max(0, Math.min(seconds, blobSamples / (capture?.sampleRate || 1)));
  patch({ positionSec: el.currentTime });
}

/** Hide the replay bar and stop playing; the reply stays available. */
export function closeCallReplay(): void {
  element?.pause();
  patch({ open: false, playing: false });
}

/** TASK-2863: the call's volume applies to replays too. */
export function setCallReplayVolume(v: number): void {
  volume = Math.min(1, Math.max(0, v));
  if (element) element.volume = volume;
}

/** Call ended: drop the held reply. */
export function resetCallReplay(): void {
  element?.pause();
  if (element) element.removeAttribute("src");
  if (blobUrl) URL.revokeObjectURL(blobUrl);
  blobUrl = null;
  blobSamples = 0;
  capture = null;
  startNew = true;
  patch({ availableSec: 0, open: false, playing: false, positionSec: 0, durationSec: 0 });
}
