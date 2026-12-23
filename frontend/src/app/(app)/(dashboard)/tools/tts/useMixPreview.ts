import { useCallback, useEffect, useRef, useState } from "react";

/**
 * TASK-3472: the mixer's one player. Every clip (the mix, a solo voice, a
 * picker audition) speaks the current Preview text via POST /v1/tts/preview.
 * Clips are cached per request body; one plays at a time.
 */
export type MixClip = { key: string; body: { voice: string; text: string; mix?: { voice: string; weight: number }[]; speed?: number } };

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
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [wave, setWave] = useState<number[]>([]);
  const [progress, setProgress] = useState(0);
  const [seconds, setSeconds] = useState<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const cache = useRef(new Map<string, { url: string; wave: number[] }>());

  const stop = useCallback(() => {
    requestRef.current?.abort();
    requestRef.current = null;
    audioRef.current?.pause();
    audioRef.current = null;
    setPlayingKey(null);
    setLoadingKey(null);
    setProgress(0);
    setError(null);
  }, []);

  useEffect(() => {
    const c = cache.current;
    return () => {
      stop();
      for (const v of c.values()) URL.revokeObjectURL(v.url);
      c.clear();
    };
  }, [stop]);

  const toggle = useCallback(async (clip: MixClip) => {
    if (playingKey === clip.key || loadingKey === clip.key) return stop();
    stop();
    setError(null);
    const controller = new AbortController();
    requestRef.current = controller;
    const id = JSON.stringify(clip.body);
    try {
      let hit = cache.current.get(id);
      if (!hit) {
        setLoadingKey(clip.key);
        const response = await fetch(`${backendServerUrl}/v1/tts/preview`, {
          method: "POST", signal: controller.signal,
          headers: { "Content-Type": "application/json" }, body: id,
        });
        if (!response.ok) {
          const payload = (await response.json().catch(() => null)) as { detail?: unknown } | null;
          throw new Error(typeof payload?.detail === "string" ? payload.detail : `Preview failed (HTTP ${response.status})`);
        }
        const blob = await response.blob();
        if (requestRef.current !== controller) return;
        hit = { url: URL.createObjectURL(blob), wave: await peaks(blob) };
        cache.current.set(id, hit);
        if (requestRef.current !== controller) return;
      }
      const audio = new Audio(hit.url);
      audioRef.current = audio;
      setWave(hit.wave);
      setSeconds(null);
      audio.addEventListener("loadedmetadata", () => { if (Number.isFinite(audio.duration)) setSeconds(audio.duration); });
      audio.addEventListener("timeupdate", () => { if (audioRef.current === audio && audio.duration) setProgress(audio.currentTime / audio.duration); });
      audio.addEventListener("ended", () => { if (audioRef.current === audio) stop(); });
      setLoadingKey(null);
      setPlayingKey(clip.key);
      await audio.play();
    } catch (err) {
      if (requestRef.current !== controller) return;
      stop();
      setError({ key: clip.key, message: err instanceof Error ? err.message : "Preview failed" });
    }
  }, [backendServerUrl, loadingKey, playingKey, stop]);

  return { toggle, stop, playingKey, loadingKey, error, wave, progress, seconds };
}

export type MixPreview = ReturnType<typeof useMixPreview>;
