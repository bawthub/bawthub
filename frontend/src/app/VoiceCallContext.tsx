"use client";

import { createContext, useContext, useState, useEffect, useRef, type MutableRefObject, type ReactNode } from "react";
import { useRealtimeAudioOutput } from "./useRealtimeAudioOutput";
import { reportSpeechWaiting } from "./nativeShell/speechActivity";
import { inNativeShell, onShellEvent } from "@/lib/nativeShell";
import { useVoiceCallControls } from "./voiceCallControls";
import { useOutputArbiter, type OutputArbiterHandle } from "./chat/voice/useOutputArbiter";
import { setSharedPlaybackStop } from "./chat/voice/stopAllPlayback";

/**
 * The shared streaming-TTS output pipeline (AudioContext + worklet + decoder +
 * iOS sink), hoisted to app-shell scope so it survives avatar/voice/chat
 * navigation instead of being rebuilt per page. (TASK-454a)
 */
export type SharedAudioOutput = ReturnType<typeof useRealtimeAudioOutput>;

interface VoiceCallState {
  /** Whether a voice call is currently active */
  isInCall: boolean;
  /** The call runs in this window, not in another one on this computer (TASK-3794). */
  callIsHere: boolean;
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
  /**
   * Ref to the Web Audio AnalyserNode connected to the live TTS output worklet.
   * Written by useVoiceCallEngine when the audio processor is active; read every frame
   * by AvatarViewer to drive lip-sync animation without causing re-renders.
   */
  outputAnalyserRef: MutableRefObject<AnalyserNode | null>;
  /**
   * App-shell-scoped streaming-TTS output pipeline (TASK-454a). A single
   * instance for the whole SPA session — consumers (chat streaming voice,
   * avatar) share this ONE AudioContext/worklet/decoder instead of each
   * building their own, so audio survives navigation between modes. The
   * pipeline is inert (no AudioContext) until the first setupOutput() call.
   */
  audioOutput: SharedAudioOutput;
  /**
   * TASK-3492: the bot whose reply is playing now, derived from the output
   * queue. Every voice pane gets its bot's replies; the queue plays them one
   * after another, so there is no speaker to claim any more.
   */
  currentSpeakerId: string | null;
  /** TASK-3492: the one queue every spoken reply and read-aloud goes through. */
  outputArbiter: OutputArbiterHandle;
}

const VoiceCallContext = createContext<VoiceCallState | null>(null);

export function VoiceCallProvider({ children }: { children: ReactNode }) {
  const [localInCall, setIsInCall] = useState(false);
  const [localCallBot, setCallBot] = useState<string | null>(null);
  const remoteCallBot = useVoiceCallControls((s) => s.remoteControls?.callBot ?? null);
  const isInCall = localInCall || !!remoteCallBot;
  const callBot = localCallBot ?? remoteCallBot;
  const [isAvatarVisible, setIsAvatarVisible] = useState(false);
  // App-shell-scoped streaming-TTS output pipeline (TASK-454a). Instantiated
  // once here so it lives above the router and is shared by every consumer.
  // Calling the hook is inert — no AudioContext is created until a consumer
  // calls audioOutput.setupOutput() inside a user gesture.
  const audioOutput = useRealtimeAudioOutput();
  const outputArbiter = useOutputArbiter(audioOutput, { inCall: isInCall, callBot });
  const currentSpeakerId = outputArbiter.state.speaking?.botId ?? null;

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
  // TASK-4056: a reload waits for every reply still in the output queue too.
  const speechWaiting = !!outputArbiter.state.speaking || outputArbiter.state.queued.length > 0;
  useEffect(() => {
    reportSpeechWaiting(speechWaiting);
    return () => reportSpeechWaiting(false);
  }, [speechWaiting]);

  const { arbiter } = outputArbiter;
  useEffect(() => setSharedPlaybackStop(() => arbiter.clear()), [arbiter]);

  return (
    <VoiceCallContext.Provider
      value={{
        isInCall,
        callIsHere: localInCall,
        setIsInCall,
        callBot,
        setCallBot,
        isAvatarVisible,
        setIsAvatarVisible,
        outputAnalyserRef,
        audioOutput,
        currentSpeakerId,
        outputArbiter,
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

/** The voice state, or null outside VoiceCallProvider (tests, embeds). */
export function useOptionalVoiceCall() {
  return useContext(VoiceCallContext);
}
