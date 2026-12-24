"use client";

/**
 * useManualSpeak — on-demand "read this message aloud" for chat bubbles
 * (TASK-535, re-adds the old FloatingTranscript per-message speaker button that
 * TASK-426 removed with the divergent client-side chunk-queue synth).
 *
 * Reuse, not resurrection. This does NOT bring back the old client-side
 * playChunkQueue synth. It drives the SAME server-owned pipeline the live chat
 * voice uses:
 *  - Audio plays through the ONE app-shell AudioContext/worklet owned by
 *    VoiceCallProvider (`voiceCall.audioOutput`) — no second audio graph.
 *  - Synthesis is server-owned: a short-lived WS to the backend's client-driven
 *    `ws /v1/tts/chat` endpoint (the sibling of `/v1/tts/chat/turns`), which
 *    takes `{type:"speak", seq, text}`, strict-resolves the voice, scrubs
 *    markdown provider-side, and streams back the same `ready`/`audio`/`done`/
 *    `error` opus frames as live turns.
 *  - Playback honors ALL the same voice settings as a live turn: the selected /
 *    overridden voice (`useChatVoiceControls.effectiveVoiceId`), the server
 *    makeup gain (`chat_output_gain`, in the `ready` frame), and the user volume
 *    preference (`chat-output-volume`). Final gain = serverGain × volume,
 *    applied via the shared `setOutputGain` (clamped [0.5, 4]).
 *  - It claims the singleton speaker lock (TASK-527) for this pane's bot so a
 *    live turn on another pane stands down and audio can't double-play.
 *
 * Scope: one manual utterance at a time per pane; clicking a playing message
 * stops it (toggle), clicking a different one supersedes. Independent of the
 * global streaming-voice toggle — you can read one bubble without turning
 * auto-voice on for every future turn.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePreference } from "@/lib/preferences";
import { useBotBySlug } from "@/lib/useBots";
import { useVoiceCall } from "../VoiceCallContext";
import { notify } from "../notifications/notify";
import { toWsUrl, useBackendServerUrl } from "../useBackendServerUrl";
import { useChatVoiceControls } from "./useChatVoiceControls";
import { OUTPUT_VOLUME_PREF_KEY } from "./voice/voicePrefs";
import { botVoice } from "./voice/botVoice";
import { useVoicePlaybackStore } from "./voice/voicePlaybackStore";
import { interruptAvatarSpeech } from "../avatar/live/liveAvatarSink";
import { reportSpeechPlaying } from "../nativeShell/speechActivity";
import { cutLiveCapture, endBubbleSpeech, pauseResponseAudio, callActive, startBubbleSpeech } from "./responseAudio/responseAudioStore";

// Poll interval to detect the worklet has drained after the server's `done`, so
// the speaking icon clears only once audio is actually finished (mirrors the
// live hook's hangover so it doesn't flicker off then on across the tail).
const DRAIN_POLL_MS = 150;
const DRAIN_EMPTY_SECONDS = 0.06;

/** During a call nothing is read aloud over it: says so and returns true. */
export function readRefusedForCall(): boolean {
  if (!callActive) return false;
  notify.info("Read aloud is paused during a call.", { dedupeKey: "read-during-call" });
  return true;
}

export interface ManualSpeak {
  /** Play (or, if already active for this id, stop) a message's text aloud. */
  speak: (messageId: string, text: string) => void;
  /** Stop any current manual playback immediately. */
  stop: () => void;
  /** Message id whose audio is currently playing, or null. */
  speakingId: string | null;
  /** Message id whose synthesis was requested but no audio has played yet. */
  loadingId: string | null;
  /** Message id whose last speak attempt errored, or null. */
  errorId: string | null;
  /** True when a voice is resolvable — the button can be shown. */
  available: boolean;
}

const NOOP: ManualSpeak = {
  speak: () => {},
  stop: () => {},
  speakingId: null,
  loadingId: null,
  errorId: null,
  available: false,
};

export const ManualSpeakContext = createContext<ManualSpeak>(NOOP);

/** Consume the per-pane manual-speak controls from a bubble/footer. */
export function useManualSpeakContext(): ManualSpeak {
  return useContext(ManualSpeakContext);
}

function useManualSpeak(selectedBot: string): ManualSpeak {
  const { bot, isLoading: botLoading } = useBotBySlug(selectedBot);
  const botDefaultVoice = botVoice(bot).voice;
  const backendServerUrl = useBackendServerUrl();
  const voiceCall = useVoiceCall();
  const arbiter = voiceCall.outputArbiter.arbiter;
  const {
    outputRef,
    bufferedSecondsRef,
    getBufferedSeconds,
    setupOutput,
    playOpusChunk,
    setOutputGain,
    resumeOutput,
    suspendOutput,
  } = voiceCall.audioOutput;

  const { effectiveVoiceId, ttsUp } = useChatVoiceControls(
    selectedBot,
    botDefaultVoice,
    botLoading,
  );
  const [volume] = usePreference<number>(OUTPUT_VOLUME_PREF_KEY, 1);

  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [errorId, setErrorId] = useState<string | null>(null);

  // Server makeup gain from the last `ready` frame; volume through a ref so the
  // frame handler stays render-stable and a mid-play volume change can reapply.
  const serverGainRef = useRef(1);
  const volumeRef = useRef(volume);
  useEffect(() => { volumeRef.current = volume; }, [volume]);
  const applyGain = useCallback(() => {
    setOutputGain(serverGainRef.current * volumeRef.current);
  }, [setOutputGain]);

  const wsRef = useRef<WebSocket | null>(null);
  const currentIdRef = useRef<string | null>(null);
  const doneRef = useRef(false);
  const drainTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Audio can arrive while a cold AudioContext is still loading its worklet +
  // decoder. Buffer those frames instead of dropping the start of short reads
  // (mirrors useStreamingVoice's pendingAudioRef).
  const pendingAudioRef = useRef<Uint8Array[]>([]);

  const clearDrainTimer = useCallback(() => {
    if (drainTimerRef.current !== null) {
      clearInterval(drainTimerRef.current);
      drainTimerRef.current = null;
    }
  }, []);

  const flushLocalAudio = useCallback(() => {
    pendingAudioRef.current = [];
    outputRef.current?.outputWorklet.port.postMessage({ type: "reset" });
    interruptAvatarSpeech();
    bufferedSecondsRef.current = 0;
  }, [outputRef, bufferedSecondsRef]);

  // Tear down the current utterance's WS + drain loop. `finished` distinguishes
  // a natural end (leave the pipeline warm, release the iOS audio session) from
  // a supersede/stop where the caller immediately starts another.
  const teardown = useCallback(
    (finished: boolean) => {
      clearDrainTimer();
      const ws = wsRef.current;
      wsRef.current = null;
      currentIdRef.current = null;
      doneRef.current = false;
      if (ws && ws.readyState <= WebSocket.OPEN) {
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "stop" }));
          }
        } catch {
          // best-effort
        }
        ws.close();
      }
      if (finished) {
        // Nobody else is driving the shared pipeline for a manual read, so
        // release the iOS audio session; a live turn or the next manual read
        // resumes it. (The live streaming hook manages its own suspend.)
        suspendOutput();
      }
    },
    [clearDrainTimer, suspendOutput],
  );

  // TASK-3492: the output queue grants this read the speaker; no audio is
  // written until it does.
  const grantedRef = useRef(false);
  const readSeqRef = useRef(0);
  const stop = useCallback(() => {
    readSeqRef.current++;
    const playing = currentIdRef.current !== null;
    if (currentIdRef.current) {
      cutLiveCapture(); // the bar keeps the part that was heard (TASK-3786)
      endBubbleSpeech(currentIdRef.current);
      pauseResponseAudio(); // a seek may have moved this read onto replay
    }
    flushLocalAudio();
    teardown(true);
    setSpeakingId(null);
    setLoadingId(null);
    if (playing && grantedRef.current) arbiter.manualEnd();
    grantedRef.current = false;
  }, [flushLocalAudio, teardown, arbiter]);

  const finishNaturally = useCallback(() => {
    if (currentIdRef.current) endBubbleSpeech(currentIdRef.current);
    teardown(true);
    setSpeakingId(null);
    setLoadingId(null);
    if (grantedRef.current) arbiter.manualEnd();
    grantedRef.current = false;
  }, [teardown, arbiter]);

  // TASK-2951/3492: the phone app moved reply audio elsewhere, or Stop was
  // pressed there; the queue drops the manual grant and we stop the read.
  const manualActive = voiceCall.outputArbiter.state.manual;
  useEffect(() => {
    if (!manualActive && grantedRef.current && currentIdRef.current !== null) {
      grantedRef.current = false;
      stop();
    }
  }, [manualActive, stop]);

  // Reapply gain live when the user's volume changes mid-playback (shared
  // GainNode adjusted in place — no reconnect).
  useEffect(() => {
    if (currentIdRef.current !== null) applyGain();
  }, [volume, applyGain]);

  const speak = useCallback(
    (messageId: string, text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      // Toggle: clicking the message that's already playing/loading stops it.
      if (currentIdRef.current === messageId) {
        stop();
        return;
      }
      if (!effectiveVoiceId || !backendServerUrl) return;
      // TASK-3892: before anything is flushed, or the tap cuts the bot off, and
      // the read then talks over the call and into its mic.
      if (readRefusedForCall()) return;

      // Supersede any in-flight manual read (flush the shared worklet so the
      // prior tail can't bleed into this one), then start fresh.
      if (currentIdRef.current) cutLiveCapture();
      flushLocalAudio();
      teardown(false);

      // TASK-3492: the read clears the auto queue and waits for the speaker
      // grant; a refusal (a call, another page) stays silent.
      if (grantedRef.current) arbiter.manualEnd();
      grantedRef.current = false;
      const read = ++readSeqRef.current;
      void arbiter.manualStart().then((ok) => {
        const current = readSeqRef.current === read && currentIdRef.current === messageId;
        if (ok && !current) { arbiter.manualEnd(); return; }
        if (!current) return;
        if (!ok) {
          endBubbleSpeech(messageId);
          teardown(true);
          currentIdRef.current = null;
          setLoadingId(null);
          setSpeakingId(null);
          notify.info("Reply audio is playing somewhere else.", { dedupeKey: "manual-read-refused" });
          return;
        }
        grantedRef.current = true;
        if (outputRef.current) {
          const pending = pendingAudioRef.current;
          pendingAudioRef.current = [];
          for (const chunk of pending) playOpusChunk(chunk);
        }
      });

      setErrorId(null);
      setLoadingId(messageId);
      setSpeakingId(null);
      currentIdRef.current = messageId;
      doneRef.current = false;
      // TASK-3050: captured like a streamed reply, so its row gets the seek bar.
      startBubbleSpeech(messageId);

      // The click is a user gesture — build/resume the AudioContext inside it so
      // autoplay policy never blocks the first audio.
      void setupOutput()
        .then(() => {
          resumeOutput();
          applyGain();
          // Flush any frames that arrived before the pipeline was ready.
          if (currentIdRef.current === messageId && grantedRef.current) {
            const pending = pendingAudioRef.current;
            pendingAudioRef.current = [];
            for (const chunk of pending) playOpusChunk(chunk);
          }
        })
        .catch(() => {
          // Surface an init failure (e.g. HTTP host: AudioWorklet needs HTTPS).
          if (currentIdRef.current === messageId) {
            endBubbleSpeech(messageId);
            setErrorId(messageId);
            setLoadingId(null);
            currentIdRef.current = null;
          }
        });

      const url =
        `${toWsUrl(backendServerUrl)}/v1/tts/chat` +
        `?voice=${encodeURIComponent(effectiveVoiceId)}`;
      const ws = new WebSocket(url);
      wsRef.current = ws;

      const isCurrent = () =>
        wsRef.current === ws && currentIdRef.current === messageId;

      ws.onmessage = (event: MessageEvent<string>) => {
        if (!isCurrent()) return;
        let msg: {
          type?: string;
          delta?: string;
          gain?: number;
          message?: string;
          fatal?: boolean;
        };
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        switch (msg.type) {
          case "ready": {
            if (typeof msg.gain === "number") serverGainRef.current = msg.gain;
            applyGain();
            // Voice resolved — request synthesis of the full message.
            try {
              ws.send(JSON.stringify({ type: "speak", seq: 1, text: trimmed }));
            } catch {
              // onclose handles teardown
            }
            break;
          }
          case "audio": {
            if (typeof msg.delta !== "string") break;
            const binary = atob(msg.delta);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
              bytes[i] = binary.charCodeAt(i);
            }
            if (outputRef.current && grantedRef.current) playOpusChunk(bytes);
            else pendingAudioRef.current.push(bytes);
            setLoadingId((prev) => (prev === messageId ? null : prev));
            setSpeakingId((prev) => (prev === messageId ? prev : messageId));
            break;
          }
          case "done": {
            // Synthesis finished; keep the icon lit until the worklet drains.
            doneRef.current = true;
            break;
          }
          case "error": {
            // Fatal (voice unavailable) or non-fatal (that seq skipped) both
            // end this one-shot read; surface the error state on the button.
            setErrorId(messageId);
            if (msg.fatal) {
              notify.warning(`Can't read this aloud: ${msg.message ?? "this voice isn't available"}. Pick another voice in the bot's settings.`, { dedupeKey: "speech-voice-unavailable" });
            }
            finishNaturally();
            break;
          }
          default:
            break;
        }
      };

      ws.onclose = () => {
        if (wsRef.current !== ws) return;
        // Connection ended. If audio already drained, finish; otherwise the
        // drain poll below will finish once the tail plays out. A close without
        // `done` still means no more audio is coming — treat it as done.
        doneRef.current = true;
        if (doneRef.current && getBufferedSeconds() < DRAIN_EMPTY_SECONDS) {
          finishNaturally();
        }
      };
      ws.onerror = () => {
        if (isCurrent()) setErrorId(messageId);
      };

      // Drain poll: clear the speaking state only once the server said `done`
      // AND the worklet buffer is empty, so the icon tracks real audio.
      clearDrainTimer();
      drainTimerRef.current = setInterval(() => {
        if (currentIdRef.current !== messageId) {
          clearDrainTimer();
          return;
        }
        if (doneRef.current && getBufferedSeconds() < DRAIN_EMPTY_SECONDS) {
          finishNaturally();
        }
      }, DRAIN_POLL_MS);
    },
    [
      effectiveVoiceId,
      backendServerUrl,
      arbiter,
      setupOutput,
      resumeOutput,
      applyGain,
      playOpusChunk,
      outputRef,
      getBufferedSeconds,
      flushLocalAudio,
      teardown,
      stop,
      finishNaturally,
      clearDrainTimer,
    ],
  );

  // Teardown on unmount: close our own WS + release the session. Do NOT shut
  // down the shared pipeline (app-shell owned, must outlive this page).
  useEffect(
    () => () => {
      clearDrainTimer();
      if (currentIdRef.current) endBubbleSpeech(currentIdRef.current);
      const ws = wsRef.current;
      wsRef.current = null;
      currentIdRef.current = null;
      if (ws && ws.readyState <= WebSocket.OPEN) ws.close();
    },
    [clearDrainTimer],
  );

  // Memoized: this is a context value read by every assistant footer, and
  // its provider re-renders per streamed token (TASK-1339).
  const available = !!effectiveVoiceId && ttsUp !== false;

  // Publish bubble playback so the composer Stop button can show and stop it.
  const setBubble = useVoicePlaybackStore((s) => s.setBubble);
  const bubbleActive = speakingId !== null || loadingId !== null;
  const bubbleSpeaking = speakingId !== null;
  const getBubbleAnalyser = useCallback(() => outputRef.current?.outputAnalyser ?? null, [outputRef]);
  useEffect(() => {
    setBubble(selectedBot, bubbleActive ? { active: true, stop, speaking: bubbleSpeaking, getAnalyser: getBubbleAnalyser } : null);
  }, [setBubble, selectedBot, bubbleActive, bubbleSpeaking, stop, getBubbleAnalyser]);
  useEffect(() => () => setBubble(selectedBot, null), [setBubble, selectedBot]);
  // TASK-3003: in the phone app, other apps' music pauses while a bubble is read.
  useEffect(() => {
    const source = `manual-speak:${selectedBot}`;
    reportSpeechPlaying(source, bubbleActive);
    return () => reportSpeechPlaying(source, false);
  }, [selectedBot, bubbleActive]);
  return useMemo(
    () => ({ speak, stop, speakingId, loadingId, errorId, available }),
    [speak, stop, speakingId, loadingId, errorId, available],
  );
}

/** Per-pane provider — instantiate once around the message list. */
export function ManualSpeakProvider({
  selectedBot,
  children,
}: {
  selectedBot: string;
  children: ReactNode;
}) {
  const value = useManualSpeak(selectedBot);
  return (
    <ManualSpeakContext.Provider value={value}>
      {children}
    </ManualSpeakContext.Provider>
  );
}
