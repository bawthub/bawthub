"use client";

/**
 * useStreamingVoice — chat streaming voice (TASK-263, server-owned rework
 * TASK-457/458).
 *
 * The SERVER now owns per-turn TTS. This hook opens ONE subscribe WebSocket to
 * the backend's `ws /v1/tts/chat/turns` endpoint for a (bot, user, voice) and
 * simply plays the paced opus audio the server pushes for each assistant turn.
 * There is no longer any client-side text watching, sentence segmentation, or
 * per-sentence submission — the backend subscribes to llm-bawt's unified event
 * stream and drives one Moshi session per turn (see chat_tts_driver.py).
 *
 * Audio plays through the SAME app-shell singleton pipeline voice calls use
 * (decoderWorker → audio-output-processor worklet, owned by VoiceCallProvider,
 * TASK-454a) so it survives avatar/voice/chat navigation on one AudioContext.
 *
 * Reliability properties, mirrored from the backend contract:
 *  - The bot's voice is pinned per WS connection; a voice the backend can't
 *    serve strictly surfaces as `error` state — never a substitute voice.
 *  - Audio is server-paced (~1x realtime) into the worklet, bounding the client
 *    buffer and cutting the main-thread refill pressure that starves heavy
 *    pages (avatar WebGL).
 *  - A `stop` frame (local barge-in) cancels the current turn's audio.
 *
 * Single-active-speaker (TASK-527 singleton speaker lock / TASK-155 split-screen):
 *  - The singleton pipeline is ONE AudioContext. If two consumers (two split
 *    panes, or two tabs) both fed it, their bots' audio would interleave. So a
 *    consumer only connects + plays while it HOLDS the shared speaker lock:
 *    `currentSpeakerId === botId` (VoiceCallContext). EITHER pane can hold it —
 *    one at a time — replacing the old static `isPrimary` position hack. The
 *    speaker toggle claims the lock; an unclaimed lock is auto-claimed on mount
 *    so single-pane chat and the avatar page play without an extra tap. A
 *    non-holder stays silent while its text still streams (TASK-528 surfaces a
 *    "speaking on the other pane" notice). (Cross-TAB single-speaker is a
 *    server-side follow-up on TASK-457.)
 */

import { TurnWords } from "./spokenWords";
import { captureLiveFrame, hasLiveSink, registerLiveSink, setLiveSpeech } from "./responseAudio/responseAudioStore";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useVoiceCall } from "../VoiceCallContext";
import { isSoundBlocked } from "../useRealtimeAudioOutput";
import { toWsUrl, useBackendServerUrl } from "../useBackendServerUrl";
import { useAppStore } from "../useAppStore";
import { interruptAvatarSpeech } from "../avatar/live/liveAvatarSink";
import { reportSpeechPlaying } from "../nativeShell/speechActivity";
import { acquirePlayback, onPlaybackRevoked, releasePlayback } from "../nativeShell/playbackLock";
import { inNativeShell } from "../nativeShell/nativeShell";
import { notify } from "../notifications/notify";
import { openChatVoiceSocket } from "./voice/speakerClaims";

export type StreamingVoiceStatus = "idle" | "speaking" | "error";

// Hangover before declaring TTS idle. When a turn's `done` frame arrives the
// worklet still has a short tail buffered; without a hangover `speaking` would
// flicker off-then-on across the gap and churn the iOS audio-session
// suspend/resume (TASK-447). Only treat sustained silence as idle.
const IDLE_HANGOVER_MS = 900;
// TASK-3169: the server sends no `done` when it cancels a turn (an aborted
// turn, turn_complete(cancelled)), so the turn latch, and with it the composer's
// Stop audio button, stayed on over silence forever. A turn with no audio or
// lifecycle frame for this long and nothing left to play is over; a late frame
// re-opens it.
export const TURN_STALL_MS = 12_000;

/** Whether an open turn has gone silent long enough to count as ended. */
export function turnStalled(turnOpen: boolean, bufferedSeconds: number, sinceProgressMs: number): boolean {
  return turnOpen && bufferedSeconds <= 0.05 && sinceProgressMs >= TURN_STALL_MS;
}

/**
 * Whether TTS still counts as speaking: audio is busy now, or it was within the
 * idle hangover. TASK-3003: `lastActiveAt` is null until audio has played, so
 * the first 900 ms after a page load (performance.now() starts near 0) don't
 * count as a hangover. They did, and every page open with Speak on paused the
 * phone's music for a moment and then let it resume.
 */
export function speechActive(busy: boolean, now: number, lastActiveAt: number | null): boolean {
  return busy || (lastActiveAt !== null && now - lastActiveAt < IDLE_HANGOVER_MS);
}
// A short silent clip played through a playsinline <audio> element inside the
// toggle tap. On iOS Safari this switches the audio session to "playback" so
// WebAudio (AudioContext) output is actually audible — without it, streaming
// TTS can be silent on iPhone even with the volume up.
const SILENT_UNLOCK_SRC = "/silent-unlock.wav";
// Reconnect backoff if the subscribe WS drops while still enabled. The server
// pushes turn audio, so we must stay connected to catch the next turn_start.
const RECONNECT_DELAY_MS = 1500;

// The output pipeline is shared across the tab, so its live chat subscription
// must be shared too. Route overlap/HMR can briefly mount two primary composers;
// without a lease both sockets enqueue a separately synthesized copy of a turn.
let activeChatVoiceLease: { close: () => void } | null = null;

interface UseStreamingVoiceArgs {
  /** The user's toggle preference (AND the voice being resolvable). */
  enabled: boolean;
  /** The selected bot's catalog voice id (BotRecord.default_voice). */
  voiceId: string | null;
  /** The bot whose turns to subscribe to (its event stream drives audio). */
  botId: string | null;
  /**
   * User volume multiplier applied ON TOP of the server's makeup gain
   * (`chat_output_gain`). 1 = server default (unchanged behavior); >1 louder,
   * <1 quieter. The final output gain is `serverGain * volume`, clamped by
   * setOutputGain to [0.5, 4]. Defaults to 1 when omitted.
   */
  volume?: number;
}

interface UseStreamingVoiceResult {
  status: StreamingVoiceStatus;
  /** Human-readable reason when status === "error". */
  error: string | null;
  /** True while TTS audio is audibly playing or queued. */
  speaking: boolean;
  /** True from the server's turn_start until done/error/stop. */
  turnActive: boolean;
  /** TASK-2951: the phone app gave this reply to another page (or a call) to play. */
  lockRefused: boolean;
  /** Stop playback now: clears local buffer + cancels the backend turn. */
  stop: () => void;
  /**
   * Call from the toggle's onClick — creates/resumes the AudioContext inside
   * a user gesture so autoplay policy never blocks playback.
   */
  prime: () => void;
  /**
   * The live output AnalyserNode of the shared audio pipeline, or null until
   * playback is initialized. Consumers (e.g. the avatar) read it every frame
   * to drive lip-sync/amplitude off the SAME audio the shared voice plays.
   */
  getAnalyser: () => AnalyserNode | null;
  /** TASK-3223: words of this turn heard so far; null without word timings. */
  getSpokenText: () => string | null;
}

export function useStreamingVoice({
  enabled,
  voiceId,
  botId,
  volume = 1,
}: UseStreamingVoiceArgs): UseStreamingVoiceResult {
  const backendServerUrl = useBackendServerUrl();
  const userId = useAppStore((s) => s.selectedUser);
  const voiceCall = useVoiceCall();
  const isInCall = voiceCall.isInCall;
  const currentSpeakerId = voiceCall.currentSpeakerId;
  const setCurrentSpeakerId = voiceCall.setCurrentSpeakerId;
  const registerVoiceConsumer = voiceCall.registerVoiceConsumer;
  const unregisterVoiceConsumer = voiceCall.unregisterVoiceConsumer;
  // Singleton speaker lock (TASK-527): this consumer drives the shared speaker
  // only while it HOLDS the lock — EITHER split pane can, one at a time. The old
  // static `isPrimary` position hack is gone; ownership is a claimable holder.
  // During a live voice CALL the call path speaks replies to the caller's own
  // utterances through its OWN pipeline (useAudioProcessor). Turns it didn't
  // start (another bot's delivery) are spoken here, for the call's bot only;
  // the server skips the call's own turns so nothing plays twice (TASK-2964).
  const isHolder = currentSpeakerId === botId;
  const inCallHere = isInCall && !!botId && voiceCall.callBot === botId;
  const active = enabled && (inCallHere || (isHolder && !isInCall));
  // Read by the socket handler, which outlives renders.
  const inCallHereRef = useRef(inCallHere);
  useEffect(() => { inCallHereRef.current = inCallHere; }, [inCallHere]);

  // This consumer wants audio (voice on + a resolvable voice + not in a call),
  // independent of who currently holds the lock. Non-voice bots never want it.
  const wantsVoice = enabled && !!voiceId && !isInCall;

  // Register as a LIVE voice consumer (one entry per mounted pane) so the lock
  // is self-healing and TASK-528 can tell real contention from a stale lock.
  const instanceId = useId();
  useEffect(() => {
    if (wantsVoice && botId) registerVoiceConsumer(instanceId, botId);
    else unregisterVoiceConsumer(instanceId);
    return () => unregisterVoiceConsumer(instanceId);
  }, [wantsVoice, botId, instanceId, registerVoiceConsumer, unregisterVoiceConsumer]);

  // Auto-claim ONLY when the speaker is unclaimed (null). Race-safe: the first
  // pane to run claims, the rest see a non-null holder and stand down. An
  // EXPLICIT tap-to-claim (setCurrentSpeakerId in the button) also lands here as
  // a non-null holder, so it is never stolen by another pane's auto-claim —
  // which is the fix for "I tapped the right pane but the left kept the speaker".
  // Stale locks (a departed holder) are handled by the release effects below,
  // NOT by newcomers racing to detect staleness via the async registry.
  useEffect(() => {
    if (wantsVoice && botId && currentSpeakerId === null) {
      setCurrentSpeakerId(botId);
    }
  }, [wantsVoice, botId, currentSpeakerId, setCurrentSpeakerId]);

  // Release the lock when this pane's voice turns off, so another pane can take
  // it. Guard on isHolder — a non-holder toggling off must NOT clobber the
  // active holder's claim.
  useEffect(() => {
    if (!enabled && isHolder && botId) {
      setCurrentSpeakerId(null);
    }
  }, [enabled, isHolder, botId, setCurrentSpeakerId]);

  // Release the lock when THIS instance stops serving the bot it was holding —
  // botId changed (single-pane bot switch) or unmount. Without this a departed
  // holder leaves a STALE lock that wedges the next voice bot silent. Refs so
  // the cleanup sees the live lock + setter. A holder that merely handed off to
  // ANOTHER pane is not released here (its botId didn't change; the lock no
  // longer points at it, so the guard below is false).
  const speakerIdRef = useRef(currentSpeakerId);
  useEffect(() => { speakerIdRef.current = currentSpeakerId; }, [currentSpeakerId]);
  const setSpeakerRef = useRef(setCurrentSpeakerId);
  useEffect(() => { setSpeakerRef.current = setCurrentSpeakerId; }, [setCurrentSpeakerId]);
  useEffect(() => {
    const heldBot = botId;
    return () => {
      if (heldBot && speakerIdRef.current === heldBot) {
        setSpeakerRef.current(null);
      }
    };
  }, [botId]);
  // App-shell-scoped output pipeline (TASK-454a): shared across chat + avatar so
  // one AudioContext/worklet/decoder survives navigation between modes. NOTE:
  // because this pipeline is owned by VoiceCallProvider (above the router), this
  // hook must NOT shut it down on unmount — it only closes its own per-page WS
  // and releases the iOS audio session. See the teardown effect below.
  const {
    outputRef,
    bufferedSecondsRef,
    getBufferedSeconds,
    setupOutput,
    playOpusChunk,
    setOutputGain,
    suspendOutput,
    resumeOutput,
    shutdownOutput,
    setFrameTap,
  } = voiceCall.audioOutput;

  // Final output gain = the server's makeup gain (`chat_output_gain`, delivered
  // in the "ready" frame) multiplied by the user's volume preference. Track the
  // last server gain in a ref so a volume change can reapply without waiting for
  // a reconnect, and read volume through a ref so onFrame stays render-stable.
  const serverGainRef = useRef(1);
  const volumeRef = useRef(volume);
  useEffect(() => { volumeRef.current = volume; }, [volume]);
  const applyGain = useCallback(() => {
    setOutputGain(serverGainRef.current * volumeRef.current);
  }, [setOutputGain]);

  const wsRef = useRef<WebSocket | null>(null);
  // Identity of the current WS ("<bot>|<user>|<voice>") so a change reconnects.
  const wsKeyRef = useRef<string | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // True between a turn_start and its done/error — drives the speaking tick.
  const turnActiveRef = useRef(false);
  const turnWordsRef = useRef(new TurnWords()); // TASK-3223
  // Set by stop(): drop any audio frames still in flight (already sent by the
  // server before our stop landed) until the next turn_start, so a stop is
  // audibly immediate and late frames can't refill the just-flushed worklet.
  const suppressAudioRef = useRef(false);
  // Set when the stall check (not a `done`) closed the turn.
  const turnStallEndedRef = useRef(false);
  // Timestamp (performance.now) of the last audio/turn progress from the WS.
  const lastProgressRef = useRef(0);
  // Timestamp (performance.now) of the last tick where TTS was actively
  // playing/queued. Drives the idle hangover so the drain tail doesn't flip
  // `speaking` off (icon flicker) or trigger the idle audio suspend.
  const lastActiveAtRef = useRef<number | null>(null);
  // Silent <audio> kept playing to hold the iOS audio session in "playback".
  const silentUnlockRef = useRef<HTMLAudioElement | null>(null);
  // True once the AudioContext has been unlocked inside a user gesture. Gates
  // the autoplay-recovery gesture handler so it only performs the INITIAL
  // unlock: after that, resumeOutput() wakes the idle-suspended pipeline on
  // demand, and a stray tap must NOT re-resume the context (which would re-hold
  // the iOS audio session we intentionally released — TASK-447). Reset to false
  // whenever the pipeline is torn down so a rebuilt context re-unlocks.
  const unlockedRef = useRef(false);

  const [error, setError] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  // TASK-2951: the app shell pauses other apps' music while a reply plays.
  useEffect(() => {
    reportSpeechPlaying(`stream:${instanceId}`, speaking);
    return () => reportSpeechPlaying(`stream:${instanceId}`, false);
  }, [instanceId, speaking]);
  const [turnActive, setTurnActive] = useState(false);
  // TASK-2951: the app shell's one-reply-at-a-time lock (playbackLock.ts).
  // "pending" holds arriving audio until the shell answers; a refusal drops
  // the turn here, since another page (or a call) is the one speaking it.
  const lockRef = useRef<"none" | "pending" | "held">("none");
  const lockTurnRef = useRef(0);
  const [lockRefused, setLockRefused] = useState(false);
  // Audio can arrive while a cold AudioContext is still loading its worklet
  // and decoder. Preserve those chunks instead of silently dropping the start
  // (or all) of short replies.
  const pendingAudioRef = useRef<Uint8Array[]>([]);

  /* ── Audio plumbing ──────────────────────────────────────────────── */

  // AudioWorklet needs a secure context (HTTPS or localhost). On the plain
  // HTTP LAN/dev hosts setupOutput throws — surface that as a clear error
  // instead of an uncaught TypeError. The shared promise serializes concurrent
  // callers in this hook; setupOutput also guards globally because the shared
  // VoiceCallContext can have more than one consumer.
  const audioReadyRef = useRef<Promise<boolean> | null>(null);
  const ensureAudio = useCallback((): Promise<boolean> => {
    // Re-entry recovery: if a prior AudioContext died (state "closed" after
    // navigating away and back, or iOS backgrounding the tab), the cached
    // promise would keep us bound to a dead context forever — audio works once,
    // then never again until the app is killed. Drop it and rebuild. (TASK-273)
    const ctx = outputRef.current?.audioContext;
    if (ctx && ctx.state === "closed") {
      shutdownOutput();
      audioReadyRef.current = null;
      unlockedRef.current = false;
    }
    // Stale-cache recovery: shutdownOutput() nulls outputRef but doesn't
    // know about audioReadyRef — if the output was torn down externally
    // (HMR effect cleanup, toggle-off, or unmount) the cached promise still
    // claims "ready" while playOpusChunk silently drops every frame. Reset
    // so the next call rebuilds the pipeline from scratch.
    if (audioReadyRef.current && !outputRef.current) {
      audioReadyRef.current = null;
    }
    if (!audioReadyRef.current) {
      audioReadyRef.current = setupOutput().then(
        () => {
          // A freshly built pipeline's GainNode defaults to 1.0. Apply the
          // current serverGain × volume immediately so the makeup gain AND the
          // user's volume survive (re)builds — the "ready" frame only fires on
          // WS connect, so a pipeline built or rebuilt later (turn_start, dead
          // context recovery) would otherwise stay at unity gain, ignoring both.
          applyGain();
          return true;
        },
        (err: unknown) => {
          audioReadyRef.current = null; // allow retry on next attempt
          setError(
            typeof window !== "undefined" && !window.isSecureContext
              ? "streaming voice needs HTTPS"
              : `audio init failed: ${err instanceof Error ? err.message : String(err)}`,
          );
          return false;
        },
      );
    }
    return audioReadyRef.current;
  }, [setupOutput, shutdownOutput, outputRef, applyGain]);

  const prime = useCallback(() => {
    // iOS Safari: play a silent playsinline <audio> inside the user gesture to
    // flip the audio session to "playback". WebAudio is otherwise muted/never
    // started on iPhone. Best-effort and inaudible (silent content) elsewhere.
    // TASK-2958: skipped on Android. There the looping media element takes a
    // second, full audio-focus hold alongside WebAudio, and the user heard
    // everything (reply included) turned down while music played.
    if (/Android/i.test(globalThis.navigator?.userAgent ?? "")) {
      silentUnlockRef.current = null;
    } else try {
      let el = silentUnlockRef.current;
      if (!el) {
        el = new Audio(SILENT_UNLOCK_SRC);
        el.loop = true;
        // Do NOT set volume = 0 or muted: on iOS a muted / zero-volume media
        // element does NOT switch the audio session to "playback", so WebAudio
        // (the TTS pipeline) stays on the ringer route and the hardware Silent
        // switch mutes it. The clip is silent CONTENT, inaudible at full volume.
        el.muted = false;
        el.setAttribute("playsinline", "");
        silentUnlockRef.current = el;
      }
      void el.play().catch(() => {});
    } catch {
      // unlock is best-effort
    }
    // Re-entry recovery on the toggle gesture: a context that's not "running"
    // (suspended/closed after navigation or iOS backgrounding) frequently won't
    // resume cleanly on iOS — rebuild fresh inside this user gesture. (TASK-273)
    const ctx = outputRef.current?.audioContext;
    if (ctx && ctx.state !== "running") {
      shutdownOutput();
      audioReadyRef.current = null;
      unlockedRef.current = false;
    }
    void ensureAudio();
    // prime() always runs inside a user gesture, so the (re)built context is
    // unlocked from here on — resumeOutput() can wake it without a gesture.
    unlockedRef.current = true;
  }, [ensureAudio, shutdownOutput, outputRef]);

  const flushLocalAudio = useCallback(() => {
    pendingAudioRef.current = [];
    outputRef.current?.outputWorklet.port.postMessage({ type: "reset" });
    interruptAvatarSpeech();
    bufferedSecondsRef.current = 0;
  }, [outputRef, bufferedSecondsRef]);

  // Live seek (TASK-2452): the reply's decoded speech is captured as it plays,
  // and a seek drops what is still queued on the live output.
  useEffect(() => {
    // Owner-scoped: unmounting one engine must not clear another engine's
    // sink (avatar + pinned pane, TASK-3273).
    const unregister = registerLiveSink({ hold: suspendOutput, release: resumeOutput, flush: flushLocalAudio });
    setFrameTap(captureLiveFrame);
    return () => {
      unregister();
      if (!hasLiveSink()) setFrameTap(null);
    };
  }, [suspendOutput, resumeOutput, flushLocalAudio, setFrameTap]);

  /* ── Subscribe WebSocket lifecycle ───────────────────────────────── */

  const clearReconnect = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const closeWs = useCallback(() => {
    clearReconnect();
    const ws = wsRef.current;
    wsRef.current = null;
    wsKeyRef.current = null;
    turnActiveRef.current = false;
    setTurnActive(false);
    if (ws && ws.readyState <= WebSocket.OPEN) ws.close();
  }, [clearReconnect]);

  // Handle one server frame. Kept in a ref-stable callback so the connect
  // effect doesn't churn the socket on every render.
  const onFrame = useCallback(
    (raw: string) => {
      let msg: {
        type?: string;
        turn_id?: string;
        seq?: number;
        delta?: string;
        message?: string;
        fatal?: boolean; reconnect?: boolean;
        gain?: number;
      };
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      const startTurn = () => {
      setError(null);
      turnStallEndedRef.current = false;
      suppressAudioRef.current = false; // a new turn clears a prior stop
      turnActiveRef.current = true;
      setTurnActive(true);
      lastProgressRef.current = performance.now();
      // Wake the pipeline + re-hold the iOS audio session before frames
      // flow (it's released when idle — TASK-447). Fire synchronously so
      // resume latency doesn't clip the leading audio.
      void silentUnlockRef.current?.play().catch(() => {});
      // A replay the user picked (or a live pause) keeps the output held,
      // so only wake it when no hold is wanted (TASK-1115).
      if (!setLiveSpeech(true, msg.turn_id ?? null)) resumeOutput();
      const flushPending = () => {
        if (suppressAudioRef.current || lockRef.current === "pending" || !outputRef.current) return;
        const pending = pendingAudioRef.current;
        pendingAudioRef.current = [];
        for (const chunk of pending) playOpusChunk(chunk);
      };
      const lockTurn = ++lockTurnRef.current;
      setLockRefused(false);
      // A browser has no lock: play as before.
      lockRef.current = inNativeShell() ? "pending" : "held";
      if (lockRef.current === "pending") void acquirePlayback(msg.turn_id ?? null, { inCall: inCallHereRef.current }).then((granted) => {
        if (lockTurnRef.current !== lockTurn) return;
        if (granted) {
          lockRef.current = "held";
          flushPending();
          return;
        }
        lockRef.current = "none";
        setLockRefused(true);
        suppressAudioRef.current = true;
        pendingAudioRef.current = [];
        turnActiveRef.current = false;
        setTurnActive(false);
        setLiveSpeech(false);
      });
      void ensureAudio().then((ready) => {
        if (!ready || suppressAudioRef.current) {
          pendingAudioRef.current = [];
          return;
        }
        flushPending();
      });
      };
      turnWordsRef.current.frame(msg, suppressAudioRef.current);
      switch (msg.type) {
        case "ready":
          if (typeof msg.gain === "number") {
            serverGainRef.current = msg.gain;
            applyGain();
          }
          break;
        case "turn_start":
          startTurn();
          break;
        case "audio": {
          if (typeof msg.delta !== "string") break;
          if (suppressAudioRef.current) break; // dropped: stopped, awaiting next turn
          lastProgressRef.current = performance.now();
          // A slow turn the stall check closed is still speaking: re-open it
          // as a fresh turn. The idle path released the playback lock and the
          // iOS session clip, so take both back (TASK-3169, TASK-2951).
          if (!turnActiveRef.current && turnStallEndedRef.current) startTurn();
          const binary = atob(msg.delta);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          if (lockRef.current === "pending") {
            pendingAudioRef.current.push(bytes);
          } else if (outputRef.current) {
            playOpusChunk(bytes);
          } else {
            pendingAudioRef.current.push(bytes);
            void ensureAudio();
          }
          break;
        }
        case "done":
          turnActiveRef.current = false;
          turnStallEndedRef.current = false;
          // Keep the UI latch on while the decoder/worklet drains. Clearing it
          // here creates an off→on flash: `done` can arrive just before the
          // worklet reports the final buffered samples. The speaking tick owns
          // the single transition to idle after the hangover.
          lastProgressRef.current = performance.now();
          break;
        case "error":
          // A failed turn may already have queued speech. Stop it locally and
          // suppress late packets until the next turn_start, just like barge-in.
          suppressAudioRef.current = true;
          // Server restart dropped the voice stream: no warning; onclose reconnects.
          flushLocalAudio(); if (msg.reconnect) { turnActiveRef.current = false; setTurnActive(false); break; }
          setError(msg.message ?? "Speech failed. Try another response or voice.");
          if (msg.fatal) {
            closeWs(); notify.warning(`Replies won't be spoken: ${msg.message ?? "this voice isn't available"}. Pick another voice in the bot's settings.`, { dedupeKey: "speech-voice-unavailable" });
          } else {
            // Per-turn failure: that turn is skipped server-side; keep going.
            turnActiveRef.current = false;
            setTurnActive(false);
            lastProgressRef.current = performance.now();
            console.warn("[streaming-voice] turn skipped:", msg.message);
            notify.warning(msg.message ?? "This reply couldn't be read aloud.", { dedupeKey: `speech-skipped:${msg.turn_id ?? ""}` }); // TASK-3274
          }
          break;
        default:
          break;
      }
    },
    [applyGain, resumeOutput, ensureAudio, playOpusChunk, closeWs, flushLocalAudio, outputRef],
  );

  // Reapply gain when the user's volume changes so the slider is live, even
  // mid-turn (no reconnect needed — the shared GainNode is adjusted in place).
  useEffect(() => {
    applyGain();
  }, [volume, applyGain]);

  // Open (and keep open) the subscribe WS whenever active + resolvable. The
  // server pushes turn audio, so we connect EAGERLY — before any turn — and
  // reconnect if the socket drops while still active.
  useEffect(() => {
    if (!active || !voiceId || !botId || !userId || !backendServerUrl) return;
    const key = `${botId}|${userId}|${voiceId}`;
    const existing = wsRef.current;
    if (
      existing &&
      wsKeyRef.current === key &&
      (existing.readyState === WebSocket.CONNECTING ||
        existing.readyState === WebSocket.OPEN)
    ) {
      return; // already connected with the right identity
    }

    let cancelled = false;
    const lease = {
      close: () => {
        cancelled = true;
        clearReconnect();
        closeWs();
      },
    };
    activeChatVoiceLease?.close();
    activeChatVoiceLease = lease;

    const connect = () => {
      if (cancelled) return;
      closeWs();
      // TASK-3276: the socket also reports this page's sends and input, so
      // one device reads each reply aloud.
      const ws = openChatVoiceSocket(toWsUrl(backendServerUrl), botId, userId, voiceId);
      wsRef.current = ws;
      wsKeyRef.current = key;
      ws.onmessage = (event: MessageEvent<string>) => onFrame(event.data);
      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
          wsKeyRef.current = null;
          turnActiveRef.current = false;
          setTurnActive(false);
          // Reconnect if we're still supposed to be listening (transient drop,
          // mobile lock, backend redeploy). A fatal error already closed us and
          // set an error state; don't fight that here.
          if (!cancelled && active) {
            clearReconnect();
            reconnectTimerRef.current = setTimeout(connect, RECONNECT_DELAY_MS);
          }
        }
      };
      ws.onerror = () => {
        setError((prev) => prev ?? null); // onclose drives reconnect
      };
    };
    connect();

    return () => {
      cancelled = true;
      clearReconnect();
      closeWs();
      if (activeChatVoiceLease === lease) activeChatVoiceLease = null;
    };
  }, [active, voiceId, botId, userId, backendServerUrl, onFrame, closeWs, clearReconnect]);

  const releaseLock = useCallback(() => {
    if (lockRef.current === "held" && inNativeShell()) releasePlayback();
    lockRef.current = "none";
    lockTurnRef.current++;
  }, []);

  // Silence this page's reply here only (the server turn may be another page's too).
  const silenceLocally = useCallback(() => {
    turnActiveRef.current = false;
    turnStallEndedRef.current = false;
    setTurnActive(false);
    suppressAudioRef.current = true; // drop in-flight frames until the next turn
    flushLocalAudio();
  }, [flushLocalAudio]);

  const stop = useCallback(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "stop" }));
    }
    silenceLocally();
    releaseLock();
  }, [silenceLocally, releaseLock]);

  // Another page (or a call) took the reply audio, or Stop was pressed there.
  useEffect(() => onPlaybackRevoked(() => {
    if (lockRef.current === "none" && !turnActiveRef.current) return;
    lockRef.current = "none";
    lockTurnRef.current++;
    silenceLocally();
  }), [silenceLocally]);
  useEffect(() => releaseLock, [releaseLock]);

  /* ── Speaking indicator ──────────────────────────────────────────── */

  useEffect(() => {
    if (!active) {
      // TASK-3169: the tick below is the only thing that drops the turn latch,
      // so an inactive hook (speaker handed elsewhere, voice off) must drop it
      // here or Stop audio stays up over silence.
      turnActiveRef.current = false;
      turnStallEndedRef.current = false;
      queueMicrotask(() => {
        setSpeaking(false);
        setTurnActive(false);
      });
      return;
    }
    const tick = setInterval(() => {
      const now = performance.now();
      const buffered = getBufferedSeconds();
      if (turnStalled(turnActiveRef.current, buffered, now - lastProgressRef.current)) {
        turnActiveRef.current = false;
        turnStallEndedRef.current = true;
      }
      const busy = turnActiveRef.current || buffered > 0.05;
      if (busy) lastActiveAtRef.current = now;
      // A short hangover after the turn ends covers the final drain tail so the
      // icon doesn't flicker and the audio session isn't churned (TASK-447).
      const isActive = speechActive(busy, now, lastActiveAtRef.current);
      if (!isActive) {
        setTurnActive(false);
        setLiveSpeech(false);
        if (lockRef.current === "held") releaseLock();
      }
      setSpeaking((prev) => {
        // Release the iOS audio session when TTS goes idle so it stops ducking
        // the user's music: pause the silent unlock AND suspend the output
        // pipeline (the playing MediaStream <audio> sink + running AudioContext
        // each hold the session even when silent — TASK-447). turn_start →
        // resumeOutput restores them before the next audio plays.
        if (prev && !isActive) {
          silentUnlockRef.current?.pause();
          suspendOutput();
        }
        return prev === isActive ? prev : isActive;
      });
    }, 200);
    return () => clearInterval(tick);
  }, [active, getBufferedSeconds, suspendOutput, releaseLock]);

  /* ── Autoplay recovery ───────────────────────────────────────────────
   * If the pref was already on at page load, the AudioContext gets created
   * outside a gesture and may start suspended. Resume — or pre-create — it on
   * the next pointer/keyboard interaction anywhere so the context starts
   * "running" inside a user-activation window.
   *
   * The silent-unlock <audio> must be .play()'d at least once inside a user
   * gesture (iOS autoplay policy). prime() does this, but it also loops the
   * audio indefinitely — which steals audio focus from the user's music even
   * when no TTS is happening. So we prime once on the first gesture, then
   * immediately pause the silent audio. turn_start re-activates it when actual
   * TTS starts, and the speaking-indicator tick pauses it when TTS ends. */
  useEffect(() => {
    if (!active) return;
    const onGesture = () => {
      // Only the INITIAL unlock needs a gesture. Once unlocked, the pipeline is
      // idle-suspended between turns to release the iOS audio session (TASK-447)
      // and resumeOutput() wakes it on demand — a stray tap must not re-resume
      // it here, or the session gets re-held while nothing is playing.
      if (unlockedRef.current) return;
      const ctx = outputRef.current?.audioContext;
      if (ctx) {
        // TASK-3020: a held, autoplay-blocked reply is the chat prompt's to
        // play or drop; resuming here would drain it into the paused sink.
        if (ctx.state === "suspended" && !isSoundBlocked()) void ctx.resume();
      } else {
        // No AudioContext yet — prime() creates both the AudioContext and the
        // silent unlock inside this gesture.
        prime();
        // Don't hold audio focus — pause immediately after the gesture
        // satisfies the iOS autoplay requirement. turn_start will .play() the
        // silent unlock again when TTS actually starts.
        silentUnlockRef.current?.pause();
      }
      unlockedRef.current = true;
    };
    window.addEventListener("pointerdown", onGesture);
    window.addEventListener("keydown", onGesture, { once: true });
    return () => {
      window.removeEventListener("pointerdown", onGesture);
      window.removeEventListener("keydown", onGesture);
    };
  }, [active, outputRef, prime]);

  /* ── Teardown on toggle-off / voice change / unmount ─────────────── */

  // TASK-3009: the output pipeline is shared by every pane. Only an instance
  // that was actually serving voice may flush or suspend it; a pane that just
  // mounted with voice off (opening a bot in split screen) would otherwise cut
  // off the other pane's playback.
  const servedRef = useRef(false);
  useEffect(() => {
    if (active && voiceId && botId && userId && backendServerUrl) {
      servedRef.current = true;
      return;
    }
    if (!servedRef.current) return;
    servedRef.current = false;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      closeWs();
      flushLocalAudio();
      silentUnlockRef.current?.pause();
      // Leave the pipeline warm but release the iOS audio session.
      suspendOutput();
      setError(null);
    });
    return () => { cancelled = true; };
  }, [active, voiceId, botId, userId, backendServerUrl, closeWs, flushLocalAudio, suspendOutput]);

  useEffect(
    () => () => {
      // The output pipeline is app-shell-owned (TASK-454a, VoiceCallProvider) and
      // MUST outlive this page — do NOT shutdown/close it here, or navigating
      // between avatar/voice/chat would tear down the shared AudioContext (the
      // exact bug 454a fixes). Only close this hook's OWN per-page WS and release
      // the iOS audio session; suspendOutput leaves the pipeline warm so the next
      // consumer (or a return to this page) resumes it without a rebuild.
      closeWs();
      if (servedRef.current) suspendOutput();
      silentUnlockRef.current?.pause();
      silentUnlockRef.current = null;
    },
    [closeWs, suspendOutput],
  );

  const status: StreamingVoiceStatus = error ? "error" : speaking ? "speaking" : "idle";

  const getAnalyser = useCallback(
    () => outputRef.current?.outputAnalyser ?? null,
    [outputRef],
  );

  const getSpokenText = () => turnWordsRef.current.heard(getBufferedSeconds());
  return { status, error, speaking, turnActive, lockRefused, stop, prime, getAnalyser, getSpokenText };
}
