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
