"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { followSpeaker } from "@/app/audioDevices";
import { useVoiceCallControls } from "@/app/voiceCallControls";
import { auditionKey, clipCacheKey, fetchAudition, type AuditionSource } from "./audition";

/** How one audition ended: played to the end, was stopped/replaced, or failed. */
export type AuditionOutcome = "ended" | "stopped" | "error";

/** Whichever hook instance is playing; starting another stops it (one at a time app-wide). */
let activeStop: (() => void) | null = null;

/** Silence any playing sample: a call is starting, or everything should stop. */
export function stopAuditions(): void {
  activeStop?.();
}

interface Clip { url: string; blob: Blob }

/**
 * TASK-2616: listed-voice previews are mostly the same line every time, so
 * their clips outlive the picker that played them (bounded, oldest out).
 */
const LISTED_CACHE_SIZE = 32;
const listedCache = new Map<string, Clip>();
/** A voice's settings changed, so its kept clips no longer match (TASK-3838). */
export function forgetListedClips() {
  for (const { url } of listedCache.values()) URL.revokeObjectURL(url);
  listedCache.clear();
}
function cacheListed(key: string, clip: Clip) {
  listedCache.set(key, clip);
  while (listedCache.size > LISTED_CACHE_SIZE) {
    const [oldest, old] = listedCache.entries().next().value!;
    listedCache.delete(oldest);
    URL.revokeObjectURL(old.url);
  }
}

/**
 * The app's one sample player: every "hear this voice" button goes through it,
 * so each sample uses the chosen speaker, stops when a call starts and never
 * plays over one.
 *
 * One audition plays at a time; tapping the playing row stops it. Rendered
 * clips are cached per voice + line for the life of the hook, so replaying a
 * Pocket clone doesn't re-clone it. Failures surface in `error` per key.
 * `play` resolves when that audition finishes, so a caller can chain them
 * (the Add sheet's Scan).
 */
export function useVoiceAudition(backendServerUrl: string) {
  const [playing, setPlaying] = useState<{ key: string; audio: HTMLAudioElement; blob: Blob } | null>(null);
  const playingKey = playing?.key ?? null;
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** Undoes what the playing clip holds: its speaker choice, and its URL when not kept. */
  const releaseRef = useRef<(() => void) | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const settleRef = useRef<((outcome: AuditionOutcome) => void) | null>(null);
  const cacheRef = useRef(new Map<string, Clip>());

  const finish = useCallback((outcome: AuditionOutcome) => {
    requestRef.current?.abort();
    requestRef.current = null;
    audioRef.current?.pause();
    audioRef.current = null;
    releaseRef.current?.();
    releaseRef.current = null;
    setPlaying(null);
    setLoadingKey(null);
    const settle = settleRef.current;
    settleRef.current = null;
    settle?.(outcome);
  }, []);
  const stop = useCallback(() => {
    setError(null);
    finish("stopped");
  }, [finish]);

  useEffect(() => {
    const cache = cacheRef.current;
    return () => {
      stop();
      for (const { url } of cache.values()) URL.revokeObjectURL(url);
      cache.clear();
    };
  }, [stop]);

  useEffect(() => () => { if (activeStop === stop) activeStop = null; }, [stop]);

  const play = useCallback(
    (source: AuditionSource, text: string): Promise<AuditionOutcome> => {
      if (activeStop && activeStop !== stop) activeStop();
      stop();
      const key = auditionKey(source);
      const call = useVoiceCallControls.getState().controls;
      if (call?.inCall || call?.isStarting) {
        setError({ key, message: "You're on a call. End it to hear samples." });
        return Promise.resolve("stopped"); // ends a Scan too
      }
      activeStop = stop;
      const cache = source.kind === "listed" ? listedCache : cacheRef.current;
      const controller = new AbortController();
      requestRef.current = controller;
      const done = new Promise<AuditionOutcome>((resolve) => { settleRef.current = resolve; });
      const current = () => requestRef.current === controller;
      void (async () => {
        const cacheKey = clipCacheKey(source, text);
        try {
          let clip = cacheKey === null ? undefined : cache.get(cacheKey);
          if (!clip) {
            setLoadingKey(key);
            const blob = await fetchAudition(backendServerUrl, source, text, controller.signal);
            if (!current()) return;
            clip = { url: URL.createObjectURL(blob), blob };
            if (cacheKey !== null && cache === listedCache) cacheListed(cacheKey, clip);
            else if (cacheKey !== null) cache.set(cacheKey, clip);
          }
          const { url, blob } = clip;
          const audio = new Audio(url);
          const leaveSpeaker = followSpeaker(audio);
          audioRef.current = audio;
          releaseRef.current = () => {
            leaveSpeaker();
            if (cacheKey === null) URL.revokeObjectURL(url);
          };
          audio.addEventListener("ended", () => { if (audioRef.current === audio) finish("ended"); });
          audio.addEventListener("error", () => {
            if (audioRef.current !== audio) return;
            setError({ key, message: "Could not play this preview" });
            finish("error");
          });
          setLoadingKey(null);
          setPlaying({ key, audio, blob });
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

  return { play, toggle, stop, playing, playingKey, loadingKey, error };
}

export type VoiceAudition = ReturnType<typeof useVoiceAudition>;
