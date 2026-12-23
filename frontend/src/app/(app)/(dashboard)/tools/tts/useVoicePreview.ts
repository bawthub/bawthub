import { useCallback, useEffect, useRef, useState } from "react";

/** Quick voice preview via POST /v1/tts/preview. One clip plays at a time. */
export function useVoicePreview(backendServerUrl: string) {
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorId, setErrorId] = useState<string | null>(null);

  const stop = useCallback(() => {
    requestRef.current?.abort();
    requestRef.current = null;
    audioRef.current?.pause();
    audioRef.current = null;
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    setPlayingId(null);
    setLoadingId(null);
  }, []);

  useEffect(() => stop, [stop]);

  /** Toggle a preview. `overrides` (Azure style/rate/...) preview unsaved tuning. */
  const play = useCallback(
    async (voiceId: string, overrides?: Record<string, unknown>) => {
      if (!backendServerUrl || !voiceId) return;
      if (playingId === voiceId && !overrides) {
        stop();
        return;
      }
      stop();
      const controller = new AbortController();
      requestRef.current = controller;
      setError(null);
      setLoadingId(voiceId);
      try {
        const response = await fetch(`${backendServerUrl}/v1/tts/preview`, {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ voice: voiceId, ...overrides }),
        });
        if (!response.ok) throw new Error(await response.text());
        const blob = await response.blob();
        if (controller.signal.aborted || requestRef.current !== controller) return;
        const url = URL.createObjectURL(blob);
        urlRef.current = url;
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.addEventListener("ended", stop);
        setPlayingId(voiceId);
        setLoadingId(null);
        await audio.play();
      } catch (error) {
        if (controller.signal.aborted || requestRef.current !== controller) return;
        stop();
        setErrorId(voiceId);
        setError(error instanceof Error ? error.message : "TTS preview failed");
      }
    },
    [backendServerUrl, playingId, stop],
  );

  return { play, stop, playingId, loadingId, error, errorId };
}

export type VoicePreview = ReturnType<typeof useVoicePreview>;
