import { useCallback, useEffect, useState } from "react";
import type { PreviewBody } from "@/lib/voiceCatalog/audition";
import { useVoiceAudition } from "@/lib/voiceCatalog/useVoiceAudition";

/**
 * TASK-3472: the mixer's clips (the mix, a solo voice, a picker audition) in
 * the app's one sample player, each speaking the current Preview text, with
 * the waveform and progress the mixer draws.
 */
export type MixClip = { key: string; body: PreviewBody };

const BARS = 96;

async function peaks(blob: Blob): Promise<number[]> {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    void ctx.close();
    const data = buf.getChannelData(0);
    const step = Math.max(1, Math.floor(data.length / BARS));
    const out: number[] = [];
    for (let b = 0; b < BARS; b++) {
      let max = 0;
      for (let i = b * step; i < Math.min(data.length, (b + 1) * step); i++) max = Math.max(max, Math.abs(data[i]));
      out.push(max);
    }
    const top = Math.max(...out, 0.001);
    return out.map((v) => Math.round((v / top) * 100));
  } catch {
    return [];
  }
}

export function useMixPreview(backendServerUrl: string) {
  const { playing, playingKey, loadingKey, error, toggle: toggleAudition, stop } = useVoiceAudition(backendServerUrl);
  const [wave, setWave] = useState<number[]>([]);
  const [progress, setProgress] = useState(0);
  const [seconds, setSeconds] = useState<number | null>(null);

  useEffect(() => {
    if (!playing) return;
    const { audio, blob } = playing;
    let live = true;
    void peaks(blob).then((next) => { if (live) setWave(next); });
    const update = () => {
      if (!Number.isFinite(audio.duration) || !audio.duration) return;
      setSeconds(audio.duration);
      setProgress(audio.currentTime / audio.duration);
    };
    update();
    audio.addEventListener("loadedmetadata", update);
    audio.addEventListener("timeupdate", update);
    return () => {
      live = false;
      audio.removeEventListener("loadedmetadata", update);
      audio.removeEventListener("timeupdate", update);
      setWave([]);
      setProgress(0);
      setSeconds(null);
    };
  }, [playing]);

  const toggle = useCallback(
    (clip: MixClip) => toggleAudition({ kind: "preview", key: clip.key, body: clip.body, keep: true }, ""),
    [toggleAudition],
  );

  return { toggle, stop, playingKey, loadingKey, error, wave, progress, seconds };
}

export type MixPreview = ReturnType<typeof useMixPreview>;
