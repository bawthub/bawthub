"use client";

import { createContext, useContext, useState, useCallback, useEffect, useRef, type MutableRefObject, type ReactNode } from "react";
import { useRealtimeAudioOutput } from "./useRealtimeAudioOutput";
import { reportSpeechPlaying } from "./nativeShell/speechActivity";
import { inNativeShell, onShellEvent } from "./nativeShell/nativeShell";
import { useVoiceCallControls } from "./voiceCallControls";

/**
 * The shared streaming-TTS output pipeline (AudioContext + worklet + decoder +
 * iOS sink), hoisted to app-shell scope so it survives avatar/voice/chat
 * navigation instead of being rebuilt per page. (TASK-454a)
 */
export type SharedAudioOutput = ReturnType<typeof useRealtimeAudioOutput>;

interface VoiceCallState {
  /** Whether a voice call is currently active */
  isInCall: boolean;
  setIsInCall: (v: boolean) => void;
  /**
   * The bot the current call is PINNED to (phone-call model). Captured when the
   * call connects and held until hangup, independent of the globally-selected
   * chat bot (`selectedBot`). null when no call is active. Consumers that are
   * part of the call surface (voice session, avatar, transcript, call bar) read
   * this so navigating to another bot's chat mid-call never switches who you're
   * talking to.
   */
  callBot: string | null;
  setCallBot: (v: string | null) => void;
  /**
   * Whether the avatar fullscreen page is currently mounted (TASK-214).
   * Voice WebSocket owner (useVoiceCallEngine) watches this and forwards it to the
   * backend as session.avatar_visible so llm-bawt can skip animation work
   * when no one can see the avatar.
   */
  isAvatarVisible: boolean;
  setIsAvatarVisible: (v: boolean) => void;
  /** TTS preview playback — shared so only one plays at a time across components */
  ttsSpeakState: { text: string; status: "loading" | "playing" } | null;
  onSpeakMessage: (text: string, voice: string, backendUrl: string) => Promise<void>;
  stopTtsPreview: () => void;
  /**
   * Ref to the Web Audio AnalyserNode connected to the live TTS output worklet.
   * Written by useVoiceCallEngine when the audio processor is active; read every frame
   * by AvatarViewer to drive lip-sync animation without causing re-renders.
   */
  outputAnalyserRef: MutableRefObject<AnalyserNode | null>;
  /** Ref tracking whether the AI is currently speaking (server audio playing). */
  aiSpeakingRef: MutableRefObject<boolean>;
  /**
   * App-shell-scoped streaming-TTS output pipeline (TASK-454a). A single
   * instance for the whole SPA session — consumers (chat streaming voice,
   * avatar) share this ONE AudioContext/worklet/decoder instead of each
   * building their own, so audio survives navigation between modes. The
   * pipeline is inert (no AudioContext) until the first setupOutput() call.
   */
  audioOutput: SharedAudioOutput;
  /**
   * Singleton speaker lock (TASK-527). The bot id currently allowed to drive the
   * one shared AudioContext, or null if unclaimed. Replaces the old static
   * `isPrimary` position hack: with split-screen (TASK-155) EITHER pane can hold
   * the speaker — one at a time — because the constraint is runtime mutual
   * exclusion (one audible stream), not a compile-time owner. A streaming-voice
   * consumer plays only while `currentSpeakerId === its botId`; the speaker
   * toggle claims the lock (setCurrentSpeakerId(botId)); a non-holder stays
   * silent while its text still streams (see TASK-528 dropped-audio notice).
   */
  currentSpeakerId: string | null;
  setCurrentSpeakerId: (v: string | null) => void;
  /**
   * Bot ids of the streaming-voice consumers CURRENTLY MOUNTED and wanting audio
   * (voice enabled + a resolvable voice + not in a call). One entry per live
   * pane. This is what makes the speaker lock self-healing and the TASK-528
   * "other pane" notice trustworthy:
   *  - A lock held by a bot NOT in this list is stale (its pane unmounted or the
   *    pane navigated to a different bot) — a live consumer reclaims it, so a
   *    lone voice bot is never wedged silent by a departed holder.
   *  - The dropped-audio notice only fires on GENUINE contention (2+ live
   *    consumers), never in a single pane where a stale lock would otherwise
   *    read as "another pane is speaking".
   * Consumers register/unregister via registerVoiceConsumer keyed on a stable
   * per-hook instance id.
   */
  voiceConsumerBots: string[];
  registerVoiceConsumer: (instanceId: string, botId: string | null) => void;
  unregisterVoiceConsumer: (instanceId: string) => void;
}

const VoiceCallContext = createContext<VoiceCallState | null>(null);

export function VoiceCallProvider({ children }: { children: ReactNode }) {
  const [isInCall, setIsInCall] = useState(false);
  const [callBot, setCallBot] = useState<string | null>(null);
  const [isAvatarVisible, setIsAvatarVisible] = useState(false);
  // Singleton speaker lock (TASK-527) — which bot may drive the shared speaker.
  const [currentSpeakerId, setCurrentSpeakerId] = useState<string | null>(null);
  // Registry of live streaming-voice consumers (instanceId → botId) so the lock
  // can self-heal and the TASK-528 notice only fires on real multi-pane
  // contention. Ref is the source of truth; the derived botId array is state so
  // consumers re-evaluate when the set of live panes changes.
  const voiceConsumersRef = useRef<Map<string, string>>(new Map());
  const [voiceConsumerBots, setVoiceConsumerBots] = useState<string[]>([]);
  const syncVoiceConsumers = useCallback(() => {
    setVoiceConsumerBots(Array.from(voiceConsumersRef.current.values()));
  }, []);
  const registerVoiceConsumer = useCallback(
    (instanceId: string, botId: string | null) => {
      if (botId) voiceConsumersRef.current.set(instanceId, botId);
      else voiceConsumersRef.current.delete(instanceId);
      syncVoiceConsumers();
    },
    [syncVoiceConsumers],
  );
  const unregisterVoiceConsumer = useCallback(
    (instanceId: string) => {
      voiceConsumersRef.current.delete(instanceId);
      syncVoiceConsumers();
    },
    [syncVoiceConsumers],
  );

  // App-shell-scoped streaming-TTS output pipeline (TASK-454a). Instantiated
  // once here so it lives above the router and is shared by every consumer.
  // Calling the hook is inert — no AudioContext is created until a consumer
  // calls audioOutput.setupOutput() inside a user gesture.
  const audioOutput = useRealtimeAudioOutput();

  // TASK-3100: an AudioContext opened during a phone call keeps the call's
  // voice-communication stream (earpiece) after hangup, so read-aloud right
  // after the call played through the earpiece. When the phone call ends and
  // the web call is over too, drop the pipeline; the next reply rebuilds it
  // as a normal media stream.
  const { shutdownOutput } = audioOutput;
  useEffect(() => {
    if (!inNativeShell()) return;
    return onShellEvent("callState", (d: { state?: string }) => {
      if (d?.state !== "ended" && d?.state !== "error") return;
      if (useVoiceCallControls.getState().controls?.inCall) return;
      shutdownOutput();
    });
  }, [shutdownOutput]);

  // Live audio analysis — written by BawtHub, read by MikaViewer every frame
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const aiSpeakingRef = useRef<boolean>(false);
  const previewAudioContextRef = useRef<AudioContext | null>(null);
  const previewAudioSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const previewAnalyserRef = useRef<AnalyserNode | null>(null);

  // Shared TTS preview — single audio instance across entire app
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const [ttsSpeakState, setTtsSpeakState] = useState<{ text: string; status: "loading" | "playing" } | null>(null);
  // TASK-2951: the app shell pauses other apps' music while the Speak button plays.
  const speakPlaying = ttsSpeakState?.status === "playing";
  useEffect(() => {
    reportSpeechPlaying("speak-button", speakPlaying);
    return () => reportSpeechPlaying("speak-button", false);
  }, [speakPlaying]);

  // Serialized preview playback queue (onSpeakMessage plays one clip at a time)
  const chunkQueueRef = useRef<string[]>([]);
  const chunkPlaybackActiveRef = useRef(false);
  // Each preview run owns a generation; stopping bumps it so an in-flight
  // fetch/resume from a stopped run can never start playing afterwards.
  const previewGenerationRef = useRef(0);
  const previewAbortRef = useRef<AbortController | null>(null);
  const previewSettleRef = useRef<(() => void) | null>(null);

  const cleanupAudioNodeGraph = useCallback(() => {
    if (outputAnalyserRef.current === previewAnalyserRef.current) {
      outputAnalyserRef.current = null;
    }
    if (previewAudioSourceRef.current) {
      try { previewAudioSourceRef.current.disconnect(); } catch { /* Already disconnected. */ }
      previewAudioSourceRef.current = null;
    }
    if (previewAnalyserRef.current) {
      try { previewAnalyserRef.current.disconnect(); } catch { /* Already disconnected. */ }
      previewAnalyserRef.current = null;
    }
  }, [outputAnalyserRef]);

  const stopTtsPreview = useCallback(() => {
    previewGenerationRef.current += 1;
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    chunkQueueRef.current = [];
    chunkPlaybackActiveRef.current = false;
    // A paused clip never fires "ended"; settle it so its blob URL is revoked.
    const settle = previewSettleRef.current;
    previewSettleRef.current = null;
    settle?.();

    if (ttsAudioRef.current) {
      ttsAudioRef.current.pause();
      ttsAudioRef.current.currentTime = 0;
      ttsAudioRef.current = null;
    }
    cleanupAudioNodeGraph();
    aiSpeakingRef.current = false;
    setTtsSpeakState(null);
  }, [aiSpeakingRef, cleanupAudioNodeGraph]);

  const playChunkQueue = useCallback(async (voice: string, backendUrl: string) => {
    if (chunkPlaybackActiveRef.current) return;
    if (!backendUrl || !voice) return;
    chunkPlaybackActiveRef.current = true;
    const generation = previewGenerationRef.current;
    const isStale = () => previewGenerationRef.current !== generation;

    while (chunkQueueRef.current.length > 0) {
      const next = chunkQueueRef.current.shift();
      if (!next) continue;
      try {
        setTtsSpeakState({ text: next, status: "loading" });
        const controller = new AbortController();
        previewAbortRef.current = controller;
        const res = await fetch(`${backendUrl}/v1/tts/preview`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ voice, text: next }),
          signal: controller.signal,
        });
        if (isStale()) return;
        if (!res.ok) continue;

        const blob = await res.blob();
        if (isStale()) return;
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        ttsAudioRef.current = audio;

        if (!previewAudioContextRef.current) {
          previewAudioContextRef.current = new AudioContext();
        }
        const audioContext = previewAudioContextRef.current;
        if (audioContext.state === "suspended") {
          await audioContext.resume();
        }
        if (isStale()) {
          URL.revokeObjectURL(url);
          return;
        }

        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 1024;
        analyser.smoothingTimeConstant = 0.72;

        const source = audioContext.createMediaElementSource(audio);
        source.connect(analyser);
        analyser.connect(audioContext.destination);

        previewAudioSourceRef.current = source;
        previewAnalyserRef.current = analyser;
        outputAnalyserRef.current = analyser;
        aiSpeakingRef.current = true;

        setTtsSpeakState({ text: next, status: "playing" });

        await new Promise<void>((resolve) => {
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            if (previewSettleRef.current === done) previewSettleRef.current = null;
            URL.revokeObjectURL(url);
            if (!isStale()) {
              cleanupAudioNodeGraph();
              ttsAudioRef.current = null;
            }
            resolve();
          };
          previewSettleRef.current = done;
          audio.addEventListener("ended", done, { once: true });
          audio.addEventListener("error", done, { once: true });
          audio.play().catch(done);
        });
      } catch (e) {
        if (isStale()) return;
        console.error("TTS chunk playback failed:", e);
      }
      if (isStale()) return;
    }

    previewAbortRef.current = null;
    chunkPlaybackActiveRef.current = false;
    aiSpeakingRef.current = false;
    if (ttsAudioRef.current == null) {
      cleanupAudioNodeGraph();
      setTtsSpeakState(null);
    }
  }, [aiSpeakingRef, cleanupAudioNodeGraph, outputAnalyserRef]);

  const onSpeakMessage = useCallback(async (text: string, voice: string, backendUrl: string) => {
    if (!backendUrl || !text.trim()) return;
    const trimmed = text.trim();
    if ((ttsAudioRef.current || ttsSpeakState?.status === "loading") && ttsSpeakState?.text === trimmed) {
      stopTtsPreview();
      return;
    }

    stopTtsPreview();
    chunkQueueRef.current.push(trimmed);
    void playChunkQueue(voice, backendUrl);
  }, [playChunkQueue, stopTtsPreview, ttsSpeakState]);

  return (
    <VoiceCallContext.Provider
      value={{
        isInCall,
        setIsInCall,
        callBot,
        setCallBot,
        isAvatarVisible,
        setIsAvatarVisible,
        ttsSpeakState,
        onSpeakMessage,
        stopTtsPreview,
        outputAnalyserRef,
        aiSpeakingRef,
        audioOutput,
        currentSpeakerId,
        setCurrentSpeakerId,
        voiceConsumerBots,
        registerVoiceConsumer,
        unregisterVoiceConsumer,
      }}
    >
      {children}
    </VoiceCallContext.Provider>
  );
}

export function useVoiceCall() {
  const ctx = useContext(VoiceCallContext);
  if (!ctx) throw new Error("useVoiceCall must be used within VoiceCallProvider");
  return ctx;
}

export type TtsSpeakState = VoiceCallState["ttsSpeakState"];
