// Saved-reply playback through WebAudio instead of an <audio> element
// (TASK-3003). On Android the WebView gives every playing media element
// Chromium's own full media audio focus, so another app's music (YouTube Music)
// gets a permanent loss and never resumes after a replay. WebAudio takes no
// focus there; the app shell already holds a transient one around replay.
//
// BufferAudio covers the HTMLAudioElement subset responseAudioStore uses:
// src, currentTime, duration, paused, play/pause/load/removeAttribute and the
// play, pause, ended, error, timeupdate, loadedmetadata and seeked events.
// The whole file is fetched and decoded before it plays; saved replies are
// short recordings, so that costs a moment rather than streaming.

import { followSpeaker } from "../../audioDevices";

let sharedContext: AudioContext | null = null;

function audioContext(): AudioContext {
  if (!sharedContext || sharedContext.state === "closed") {
    sharedContext = new AudioContext();
    followSpeaker(sharedContext);
  }
  return sharedContext;
}

const TIMEUPDATE_MS = 250;

export class BufferAudio extends EventTarget {
  preload = "metadata";
  private url = "";
  private buffer: AudioBuffer | null = null;
  private loading: Promise<AudioBuffer | null> | null = null;
  private generation = 0;
  private source: AudioBufferSourceNode | null = null;
  /** Position while paused, or the position playback started from. */
  private offset = 0;
  /** Context time that `offset` corresponds to while playing. */
  private startedAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  paused = true;

  get src(): string { return this.url; }
  set src(value: string) {
    this.stopSource();
    this.url = value;
    this.buffer = null;
    this.offset = 0;
    this.generation++;
    this.loading = value ? this.decode(value, this.generation) : null;
    if (!this.paused) { this.paused = true; this.emit("pause"); }
  }

  getAttribute(name: string): string | null {
    return name === "src" && this.url ? this.url : null;
  }

  removeAttribute(name: string): void {
    if (name === "src") this.src = "";
  }

  load(): void { /* src assignment already loads */ }

  get duration(): number { return this.buffer ? this.buffer.duration : NaN; }

  get currentTime(): number {
    if (this.paused || !this.source) return this.offset;
    const at = this.offset + (audioContext().currentTime - this.startedAt);
    return this.buffer ? Math.min(at, this.buffer.duration) : at;
  }
  set currentTime(value: number) {
    const at = Math.max(0, this.buffer ? Math.min(value, this.buffer.duration) : value);
    if (!this.paused && this.buffer) {
      this.stopSource();
      this.startSource(at);
    } else {
      this.offset = at;
    }
    this.emit("seeked");
    this.emit("timeupdate");
  }

  async play(): Promise<void> {
    const ctx = audioContext();
    // Start the resume inside the caller's gesture, before any await.
    const resumed = ctx.state === "suspended" ? ctx.resume() : Promise.resolve();
    const generation = this.generation;
    const buffer = this.buffer ?? (await this.loading);
    await resumed;
    if (generation !== this.generation) return; // src changed while loading
    if (!buffer) throw new Error("no audio");
    if (!this.paused) return;
    if (this.offset >= buffer.duration) this.offset = 0;
    this.paused = false;
    this.startSource(this.offset);
    this.emit("play");
  }

  pause(): void {
    if (this.paused) return;
    this.offset = this.currentTime;
    this.stopSource();
    this.paused = true;
    this.emit("pause");
  }

  private async decode(url: string, generation: number): Promise<AudioBuffer | null> {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buffer = await audioContext().decodeAudioData(await res.arrayBuffer());
      if (generation !== this.generation) return null;
      this.buffer = buffer;
      this.emit("loadedmetadata");
      return buffer;
    } catch {
      if (generation === this.generation) this.emit("error");
      return null;
    }
  }

  private startSource(at: number): void {
    const ctx = audioContext();
    const node = ctx.createBufferSource();
    node.buffer = this.buffer;
    node.connect(ctx.destination);
    node.onended = () => {
      if (this.source !== node) return; // stopped for a pause, seek or new src
      this.source = null;
      this.stopTimer();
      this.offset = this.buffer?.duration ?? this.offset;
      this.paused = true;
      this.emit("timeupdate");
      this.emit("pause");
      this.emit("ended");
    };
    this.offset = at;
    this.startedAt = ctx.currentTime;
    this.source = node;
    node.start(0, at);
    this.stopTimer();
    this.timer = setInterval(() => this.emit("timeupdate"), TIMEUPDATE_MS);
  }

  private stopSource(): void {
    const node = this.source;
    this.source = null;
    this.stopTimer();
    if (!node) return;
    node.onended = null;
    try { node.stop(); } catch { /* already stopped */ }
    node.disconnect();
  }

  private stopTimer(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private emit(type: string): void {
    this.dispatchEvent(new Event(type));
  }
}

/** Android WebView only: elsewhere the element keeps iOS's silent-switch
 * bypass (WebAudio is muted by it) and desktop media controls. */
export function prefersBufferPlayback(): boolean {
  return typeof AudioContext !== "undefined"
    && /Android/i.test(globalThis.navigator?.userAgent ?? "");
}
