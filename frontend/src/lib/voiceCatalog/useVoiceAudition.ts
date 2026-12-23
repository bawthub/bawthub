"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { auditionKey, fetchAudition, type AuditionSource } from "./audition";

/** How one audition ended: played to the end, was stopped/replaced, or failed. */
export type AuditionOutcome = "ended" | "stopped" | "error";

/** Whichever hook instance is playing; starting another stops it (one at a time app-wide). */
let activeStop: (() => void) | null = null;

/**
 * TASK-2616: listed-voice previews are mostly the same line every time, so
 * their clips outlive the picker that played them (bounded, oldest out).
 */
const LISTED_CACHE_SIZE = 32;
const listedCache = new Map<string, string>();
/** A voice's settings changed, so its kept clips no longer match (TASK-3838). */
export function forgetListedClips() {
  for (const url of listedCache.values()) URL.revokeObjectURL(url);
  listedCache.clear();
}
function cacheListed(key: string, url: string) {
  listedCache.set(key, url);
  while (listedCache.size > LISTED_CACHE_SIZE) {
    const [oldest, oldUrl] = listedCache.entries().next().value!;
    listedCache.delete(oldest);
    URL.revokeObjectURL(oldUrl);
  }
}

/**
 * One audition plays at a time; tapping the playing row stops it. Rendered
 * clips are cached per voice + line for the life of the hook, so replaying a
 * Pocket clone doesn't re-clone it. Failures surface in `error` per key.
 * `play` resolves when that audition finishes, so a caller can chain them
 * (the Add sheet's Scan).
 */
export function useVoiceAudition(backendServerUrl: string) {
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const settleRef = useRef<((outcome: AuditionOutcome) => void) | null>(null);
  const cacheRef = useRef(new Map<string, string>());

  const finish = useCallback((outcome: AuditionOutcome) => {
    requestRef.current?.abort();
    requestRef.current = null;
    audioRef.current?.pause();
    audioRef.current = null;
    setPlayingKey(null);
    setLoadingKey(null);
    const settle = settleRef.current;
    settleRef.current = null;
    settle?.(outcome);
  }, []);
  const stop = useCallback(() => finish("stopped"), [finish]);

  useEffect(() => {
    const cache = cacheRef.current;
    return () => {
      stop();
      for (const url of cache.values()) URL.revokeObjectURL(url);
      cache.clear();
    };
  }, [stop]);

  useEffect(() => () => { if (activeStop === stop) activeStop = null; }, [stop]);

  const play = useCallback(
    (source: AuditionSource, text: string): Promise<AuditionOutcome> => {
      if (activeStop && activeStop !== stop) activeStop();
      stop();
      activeStop = stop;
      const key = auditionKey(source);
      const listed = source.kind === "listed";
      setError(null);
      const controller = new AbortController();
      requestRef.current = controller;
      const done = new Promise<AuditionOutcome>((resolve) => { settleRef.current = resolve; });
      const current = () => requestRef.current === controller;
      void (async () => {
        const cacheKey = `${key}\n${text}`;
        try {
          let url = listed ? listedCache.get(cacheKey) : cacheRef.current.get(cacheKey);
          if (!url) {
            setLoadingKey(key);
            const blob = await fetchAudition(backendServerUrl, source, text, controller.signal);
            if (!current()) return;
            url = URL.createObjectURL(blob);
            if (listed) cacheListed(cacheKey, url);
            else cacheRef.current.set(cacheKey, url);
          }
          const audio = new Audio(url);
          audioRef.current = audio;
          audio.addEventListener("ended", () => { if (audioRef.current === audio) finish("ended"); });
          audio.addEventListener("error", () => {
            if (audioRef.current !== audio) return;
            setError({ key, message: "Could not play this preview" });
            finish("error");
          });
          setLoadingKey(null);
          setPlayingKey(key);
          await audio.play();
        } catch (err) {
          if (!current()) return;
          setError({ key, message: err instanceof Error ? err.message : "Preview failed" });
          finish("error");
        }
      })();
      return done;
    },
    [backendServerUrl, finish, stop],
  );

  const toggle = useCallback(
    async (source: AuditionSource, text: string) => {
      const key = auditionKey(source);
      if (playingKey === key || loadingKey === key) {
        stop();
        return;
      }
      await play(source, text);
    },
    [playingKey, loadingKey, play, stop],
  );

  return { play, toggle, stop, playingKey, loadingKey, error };
}

export type VoiceAudition = ReturnType<typeof useVoiceAudition>;
