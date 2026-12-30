/**
 * TASK-2884: keep a call's audio running when the output route changes.
 *
 * Android Chrome suspends a page's AudioContexts when Bluetooth headphones
 * switch to the call (communication) route, and nothing resumed them: the
 * recorder's context stopped encoding, so the speech server got no audio and
 * the bot never answered. While the call lasts, any suspended or interrupted
 * context is resumed, on its own state change and on every device change.
 *
 * Returns the cleanup that removes the listeners.
 */
export function keepCallAudioRunning(contexts: (AudioContext | null | undefined)[]): () => void {
  const live = contexts.filter((ctx): ctx is AudioContext => Boolean(ctx));
  let stopped = false;
  const resume = (ctx: AudioContext) => {
    if (stopped) return;
    const state = ctx.state as string;
    if (state === "suspended" || state === "interrupted") void ctx.resume().catch(() => undefined);
  };
  const handlers = live.map((ctx) => {
    const onState = () => resume(ctx);
    ctx.addEventListener?.("statechange", onState);
    return () => ctx.removeEventListener?.("statechange", onState);
  });
  const media = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  const onDevices = () => live.forEach(resume);
  media?.addEventListener?.("devicechange", onDevices);
  return () => {
    stopped = true;
    handlers.forEach((remove) => remove());
    media?.removeEventListener?.("devicechange", onDevices);
  };
}

/** Audio whose clock stood still this long is stuck. Under the second of sound its mic node keeps, so words survive the restart. */
const STUCK_MS = 600;
/** How long a restart gets before the next one. */
const RESTART_EVERY_MS = 1_000;
/** Stuck audio may never answer that it paused, so it is resumed anyway. */
const PAUSE_ANSWER_MS = 200;

/**
 * TASK-4506: restarts a call's audio when it says it runs but its clock stands still.
 *
 * iOS puts the app in the background for a moment as a phone call starts. Once
 * the page's audio came back "running" with its clock stopped: the call showed
 * as connected, and heard nothing until it was hung up. No state change says
 * so, and resuming audio that already "runs" does nothing, so it is paused first.
 *
 * Call the result each time the app's mic sends sound. Off screen it waits:
 * iOS stops the audio there itself (see `silentLoop`).
 */
export function restartStuckAudio(ctx: AudioContext, onRestart: (stuckMs: number) => void): () => void {
  let clock = -1;
  let since = 0;
  let restartedAt = -Infinity;
  return () => {
    const now = Date.now();
    if (ctx.state !== "running" || document.visibilityState !== "visible" || ctx.currentTime !== clock) {
      clock = ctx.state === "running" && document.visibilityState === "visible" ? ctx.currentTime : -1;
      since = 0;
      return;
    }
    since ||= now;
    if (now - since < STUCK_MS || now - restartedAt < RESTART_EVERY_MS) return;
    restartedAt = now;
    onRestart(now - since);
    void Promise.race([ctx.suspend(), new Promise((done) => setTimeout(done, PAUSE_ANSWER_MS))])
      .catch(() => undefined)
      .then(() => ctx.state === "closed" ? undefined : ctx.resume())
      .catch(() => undefined);
  };
}

/** How often a silent loop that iOS stopped is started again. */
const LOOP_RETRY_MS = 1_000;

/**
 * TASK-4664: iOS takes a page that plays a sound longer than 0.95 s for the phone's music player,
 * so after the call the play button went to this silence instead of the caller's music. That stays
 * so once the sound is gone; a shorter one never counts (WebKit: "audio too short for NowPlaying").
 */
const SILENCE_SECONDS = 0.5;

/** The silence as a WAV file. */
function silentWav(): Blob {
  const rate = 8_000;
  const bytes = rate * SILENCE_SECONDS * 2;
  const view = new DataView(new ArrayBuffer(44 + bytes));
  const text = (at: number, value: string) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF"); view.setUint32(4, 36 + bytes, true);
  text(8, "WAVEfmt "); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); // PCM, mono
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, bytes, true);
  return new Blob([view.buffer as ArrayBuffer], { type: "audio/wav" });
}

/**
 * TASK-4554: keeps a call's audio running while the iPhone app is off screen.
 *
 * iOS stops a page's AudioContext about a second after its app leaves the
 * screen, even mid-call, unless the page also plays a media element. Measured
 * on an iPhone: `navigator.audioSession.type` doesn't change that ("playback"
 * stops too, "play-and-record" never starts), and a silent loop does.
 *
 * `play` is cheap to call often: it only starts a loop that isn't playing.
 */
export function silentLoop(): { play: () => void; stop: () => void } {
  const url = URL.createObjectURL(silentWav());
  const loop = new Audio(url);
  loop.loop = true;
  let triedAt = -Infinity;
  let stopped = false;
  return {
    play: () => {
      if (stopped || !loop.paused || Date.now() - triedAt < LOOP_RETRY_MS) return;
      triedAt = Date.now();
      void loop.play().catch(() => undefined);
    },
    stop: () => {
      stopped = true;
      loop.pause();
      // Let go, not only paused, so nothing is left that a play button could start.
      loop.removeAttribute("src");
      loop.load();
      URL.revokeObjectURL(url);
    },
  };
}

/** What the call's microphone is doing, for the diagnostics snapshot. */
export function micSnapshot(recorder: { audioContext?: AudioContext; stream?: MediaStream; encodedSamplePosition?: number } | null | undefined) {
  if (!recorder) return null;
  const track = recorder.stream?.getAudioTracks?.()[0];
  const settings = track?.getSettings?.() as (MediaTrackSettings & { sampleRate?: number }) | undefined;
  return {
    ctxState: recorder.audioContext?.state ?? null,
    ctxRate: recorder.audioContext?.sampleRate ?? null,
    encodedSeconds: typeof recorder.encodedSamplePosition === "number" ? Number((recorder.encodedSamplePosition / 48000).toFixed(2)) : null,
    track: track ? { label: track.label, readyState: track.readyState, muted: track.muted, enabled: track.enabled, rate: settings?.sampleRate ?? null,
      // TASK-2947: on Android, echo cancellation decides call vs media audio mode.
      echoCancellation: settings?.echoCancellation ?? null, deviceId: settings?.deviceId ? settings.deviceId.slice(0, 8) : null } : null,
  };
}
