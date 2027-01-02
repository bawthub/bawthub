"use client";

/**
 * useStreamingVoice — chat streaming voice (TASK-263, server-owned rework
 * TASK-457/458).
 *
 * The server owns per-turn TTS (chat_tts_driver.py). This hook opens ONE
 * subscribe WebSocket to `ws /v1/tts/chat/turns` for a (bot, user, voice) and
 * plays the paced opus audio the server pushes for each assistant turn, through
 * the app-shell singleton pipeline voice calls use (VoiceCallProvider,
 * TASK-454a), so it survives navigation on one AudioContext.
 *
 *  - The voice is pinned per connection; one the backend can't serve surfaces
 *    as `error`, never a substitute voice.
 *  - Audio is server-paced (~1x realtime), bounding the client buffer.
 *  - A `stop` frame (local barge-in) cancels the current turn's audio.
 *
 * Which device reads a reply aloud is the server's choice (TASK-3276): every
 * open pane keeps its socket and reports what it sent and when it was last used
 * (`voice/speakerClaims.ts`), and the server sends the audio to one of them.
 */

import { TurnWords } from "./spokenWords";
import { noteSpeechFrame } from "./responseAudio/replySpeech";
import { liveSink, registerLiveSink } from "./responseAudio/liveSink";
import { captureLiveFrame, setLiveSpeech } from "./responseAudio/responseAudioStore";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useVoiceCall } from "../VoiceCallContext";
import { isSoundBlocked } from "../useRealtimeAudioOutput";
import { toWsUrl, useBackendServerUrl } from "../useBackendServerUrl";
import { useAppStore } from "@/lib/useAppStore";
import { contextStopped, nativeSpeechAvailable } from "../nativeShell/nativeSpeech";
import { inNativeShell } from "@/lib/nativeShell";
import { outsideAiOpenNow, useOutsideAiOpen } from "../nativeShell/outsideAi";
import { reportSpeechPlaying } from "../nativeShell/speechActivity";
import { notify } from "@/lib/notifications/notify";
import { PlaybackCheck } from "./voice/playbackAudible";
import { reconnectDelayMs, speechActive, turnStalled } from "./voice/speechTiming";
import { openChatVoiceSocket } from "./voice/speakerClaims";

export type StreamingVoiceStatus = "idle" | "speaking" | "error";

// Silent playsinline clip played in the toggle tap: switches iOS Safari's audio session to "playback".
const SILENT_UNLOCK_SRC = "/silent-unlock.wav";

// The output pipeline is shared across the tab, so its live chat subscription
// must be shared too. Route overlap/HMR can briefly mount two primary composers;
// without a lease both sockets enqueue a separately synthesized copy of a turn.
// TASK-3492: one lease per bot, since every voice pane now keeps its socket.
const activeChatVoiceLeases = new Map<string, { close: () => void }>();

interface UseStreamingVoiceArgs {
  /** The user's toggle preference (AND the voice being resolvable). */
  enabled: boolean;
  /** The selected bot's catalog voice id (BotRecord.default_voice). */
  voiceId: string | null;
  /** The bot's own speech speed; null follows the voice's. */
  speed?: number | null;
  /** The bot whose turns to subscribe to (its event stream drives audio). */
  botId: string | null;
  /**
   * User volume multiplier applied ON TOP of the server's makeup gain
   * (`chat_output_gain`). 1 = server default (unchanged behavior); >1 louder,
   * <1 quieter. The final output gain is `serverGain * volume`, capped by
   * setOutputGain at 4. Defaults to 1 when omitted.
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
  speed = null,
  botId,
  volume = 1,
}: UseStreamingVoiceArgs): UseStreamingVoiceResult {
  const backendServerUrl = useBackendServerUrl();
  const userId = useAppStore((s) => s.selectedUser);
  const voiceCall = useVoiceCall();
  const isInCall = voiceCall.isInCall;
  const arbiterHandle = voiceCall.outputArbiter;
  const arbiter = arbiterHandle.arbiter;
  // The handle object changes with every queue update; socket and frame
  // callbacks depend only on its stable members, or each update redials the
  // socket mid-turn and the reply's audio never arrives.
  const { registerSocket, unregisterSocket, outputReady } = arbiterHandle;
  // TASK-3492: every voice pane keeps its socket; the app-shell output queue
  // plays each bot's replies one after another. During a live voice CALL the
  // call path speaks replies to the caller's own utterances through its OWN
  // pipeline (useAudioProcessor); turns it didn't start are spoken here, for
  // the call's bot only (TASK-2964), and other bots' turns are skipped by the
  // queue.
  const inCallHere = isInCall && !!botId && voiceCall.callBot === botId;
  // TASK-4766: the voice can be an outside company's. The iPhone app speaks no reply before that is allowed.
  const outsideAiOpen = useOutsideAiOpen();
  // TASK-3794: a call running in another window on this computer is heard there only.
  const active = enabled && outsideAiOpen && (isInCall ? inCallHere && voiceCall.callIsHere : true);
  const instanceId = useId();
  // App-shell-scoped output pipeline (TASK-454a): shared across chat + avatar so
  // one AudioContext/worklet/decoder survives navigation between modes. NOTE:
  // because this pipeline is owned by VoiceCallProvider (above the router), this
  // hook must NOT shut it down on unmount — it only closes its own per-page WS
  // and releases the iOS audio session. See the teardown effect below.
  const {
    outputRef,
    getBufferedSeconds,
    resetOutput,
    setupOutput,
    setOutputGain,
    suspendOutput,
    resumeOutput,
    shutdownOutput,
    setFrameTap,
    framesWritten,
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
  const reconnectAttemptRef = useRef(0), closeReasonRef = useRef<string | null>(null);
  // True between a turn_start and its done/error — drives the speaking tick.
  const turnActiveRef = useRef(false);
  const turnWordsRef = useRef(new TurnWords()); // TASK-3223
  const playbackCheck = useRef(new PlaybackCheck()); // TASK-3402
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
  const liveTurnIdRef = useRef<string | null>(null);
  // TASK-2951/3492: the phone app gave this bot's latest reply to another
  // page or a call; the queue owns the grant and records the refusal.
  const lastSkip = arbiterHandle.state.skipped.find((s) => s.botId === botId);
  const lockRefused = !!lastSkip && (lastSkip.reason === "refused" || lastSkip.reason === "elsewhere")
    && arbiterHandle.state.speaking?.botId !== botId;

  /* ── Audio plumbing ──────────────────────────────────────────────── */

  // A setup failure becomes this hook's error, not an uncaught one. The shared
  // promise serializes concurrent callers in this hook; setupOutput also guards globally because the shared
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
          setError(`audio init failed: ${err instanceof Error ? err.message : String(err)}`);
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
    // TASK-4248: nor where the iPhone app plays the sound; there it stops the music.
    if (/Android/i.test(globalThis.navigator?.userAgent ?? "") || nativeSpeechAvailable()) {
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
    resetOutput();
  }, [resetOutput]);

  // Live seek (TASK-2452): the reply's decoded speech is captured as it plays,
  // and a seek drops what is still queued on the live output.
  useEffect(() => {
    // Owner-scoped: unmounting one engine must not clear another engine's
    // sink (avatar + pinned pane, TASK-3273).
    const unregister = registerLiveSink({ hold: suspendOutput, release: resumeOutput, flush: flushLocalAudio, buffered: getBufferedSeconds });
    setFrameTap(captureLiveFrame);
    return () => {
      unregister();
      if (!liveSink()) setFrameTap(null);
    };
  }, [suspendOutput, resumeOutput, flushLocalAudio, getBufferedSeconds, setFrameTap]);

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
    if (ws) unregisterSocket(instanceId);
    if (ws && ws.readyState <= WebSocket.OPEN) ws.close();
  }, [clearReconnect, unregisterSocket, instanceId]);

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
        fatal?: boolean; reconnect?: boolean; retryable?: boolean;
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
        liveTurnIdRef.current = msg.turn_id ?? null;
        setTurnActive(true);
        lastProgressRef.current = performance.now();
        // Wake the pipeline + re-hold the iOS audio session before frames
        // flow (it's released when idle — TASK-447).
        if (!nativeSpeechAvailable()) void silentUnlockRef.current?.play().catch(() => {});
        // A replay the user picked (or a live pause) keeps the output held,
        // so only wake it when no hold is wanted (TASK-1115).
        const held = setLiveSpeech(true, msg.turn_id ?? null);
        // TASK-3547: the report also says where the turn is in the output
        // queue and how many frames reached the speaker, not just this socket.
        const turnId = msg.turn_id ?? null;
        const writtenAtStart = framesWritten();
        if (!playbackCheck.current.start(turnId, held, () => ({ suppressed: suppressAudioRef.current, held, visibility: document.visibilityState,
          pending: !outputRef.current, contextState: outputRef.current?.audioContext.state ?? "suspended",
          queue: botId && turnId ? arbiter.phaseOf(instanceId, turnId) : undefined,
          written: framesWritten() - writtenAtStart }), () => wsRef.current)) resumeOutput();
        // TASK-3492: the queue decides when (and whether) this turn plays.
        if (botId && msg.turn_id) arbiter.turnStart(instanceId, botId, msg.turn_id);
        void ensureAudio().then((ready) => { if (ready) outputReady(); });
      };
      turnWordsRef.current.frame(msg, suppressAudioRef.current);
      noteSpeechFrame(msg);
      switch (msg.type) {
        case "ready":
          reconnectAttemptRef.current = 0;
          if (typeof msg.gain === "number") {
            serverGainRef.current = msg.gain;
            applyGain();
          }
          break;
        case "turn_start":
          startTurn();
          break;
        // TASK-3562: replies the server holds behind the one it is speaking.
        case "turn_pending":
          if (botId && msg.turn_id) arbiter.turnPending(instanceId, botId, msg.turn_id);
          break;
        case "turn_pending_end":
          if (msg.turn_id) arbiter.turnPendingEnd(instanceId, msg.turn_id);
          break;
        // TASK-4930: the user sent something. What was written before it stays text.
        case "cut":
          arbiter.cut(instanceId);
          turnActiveRef.current = turnStallEndedRef.current = false;
          setTurnActive(false);
          break;
        case "audio": {
          if (typeof msg.delta !== "string") break;
          if (suppressAudioRef.current) break; // dropped: stopped, awaiting next turn
          lastProgressRef.current = performance.now();
          // A slow turn the stall check closed is still speaking: re-open it
          // as a fresh turn. The idle path released the playback lock and the
          // iOS session clip, so take both back (TASK-3169, TASK-2951).
          // TASK-4681: likewise when the output went to rest between two bubbles.
          if ((!turnActiveRef.current && turnStallEndedRef.current)
            || (msg.turn_id && arbiter.needsWake(instanceId, msg.turn_id))) startTurn();
          playbackCheck.current.received++;
          const binary = atob(msg.delta);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          if (msg.turn_id) arbiter.audio(instanceId, msg.turn_id, bytes);
          if (!outputRef.current) void ensureAudio().then((ready) => { if (ready) outputReady(); });
          playbackCheck.current.played++;
          break;
        }
        case "bubble_end":
          if (msg.turn_id) arbiter.bubbleEnd(instanceId, msg.turn_id);
          break;
        case "done":
          if (msg.turn_id) arbiter.done(instanceId, msg.turn_id);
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
          if (msg.turn_id) arbiter.done(instanceId, msg.turn_id); // TASK-3492: the queue moves on
          if (msg.reconnect) { turnActiveRef.current = false; setTurnActive(false); break; }
          setError(msg.message ?? "Speech failed. Try another response or voice.");
          if (msg.fatal) {
            closeReasonRef.current = `fatal${msg.retryable ? " (retryable)" : ""}: ${msg.message ?? ""}`;
            if (!msg.retryable) notify.warning(`Replies won't be spoken: ${msg.message ?? "this voice isn't available"}. Pick another voice in the bot's settings.`, { dedupeKey: "speech-voice-unavailable" });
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
    [applyGain, resumeOutput, ensureAudio, outputRef, arbiter, outputReady, botId, instanceId, framesWritten],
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
    const key = `${botId}|${userId}|${voiceId}|${speed}`;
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
    activeChatVoiceLeases.get(botId)?.close();
    activeChatVoiceLeases.set(botId, lease);

    const retry = () => {
      const delay = reconnectDelayMs(reconnectAttemptRef.current++);
      clearReconnect();
      if (!cancelled) reconnectTimerRef.current = setTimeout(connect, delay);
      return delay;
    };
    // TASK-4766: the server looks the voice up again on every connect, so the iPhone
    // app reads what is allowed right before each one. The open socket keeps its voice.
    const connect = () => {
      if (cancelled) return;
      if (!inNativeShell()) return dial();
      void outsideAiOpenNow().then((open) => {
        if (cancelled) return;
        if (open) dial();
        else retry();
      });
    };
    const dial = () => {
      closeWs();
      // TASK-3276: the socket also reports this page's sends and input, so
      // one device reads each reply aloud.
      const ws = openChatVoiceSocket(toWsUrl(backendServerUrl), botId, userId, voiceId, speed);
      wsRef.current = ws;
      wsKeyRef.current = key;
      registerSocket(instanceId, ws, botId);
      // A closed socket's late frames belong to the old bot: ignore them.
      ws.onmessage = (event: MessageEvent<string>) => { if (wsRef.current === ws) onFrame(event.data); };
      ws.onclose = (ev: CloseEvent) => {
        if (wsRef.current === ws) {
          // Any close reconnects while listening (TASK-3479), backoff resets on "ready".
          const delay = retry();
          console.info(`[streaming-voice] listener closed code=${ev.code} ${closeReasonRef.current ?? ev.reason}; retry in ${delay}ms`);
          closeReasonRef.current = wsRef.current = wsKeyRef.current = null;
          unregisterSocket(instanceId);
          turnActiveRef.current = false; setTurnActive(false);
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
      if (activeChatVoiceLeases.get(botId) === lease) activeChatVoiceLeases.delete(botId);
    };
  }, [active, voiceId, speed, botId, userId, backendServerUrl, onFrame, closeWs, clearReconnect, registerSocket, unregisterSocket, instanceId]);

  // TASK-3492: Stop skips the reply playing now; the queue sends a scoped
  // server stop only while that turn is still arriving, then plays the next.
  const stop = useCallback(() => {
    turnActiveRef.current = false;
    turnStallEndedRef.current = false;
    setTurnActive(false);
    arbiter.skip();
  }, [arbiter]);

  useEffect(() => () => playbackCheck.current.cancel(), []);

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
      arbiter.tick(); // TASK-3492: drains, waits and arrival gaps
      const now = performance.now();
      const buffered = getBufferedSeconds();
      if (turnStalled(turnActiveRef.current, buffered, now - lastProgressRef.current)) {
        turnActiveRef.current = false;
        turnStallEndedRef.current = true;
      }
      // TASK-3492: this pane is speaking only while its bot heads the queue.
      const q = arbiter.getState();
      const mine = q.speaking?.botId === botId;
      const busy = mine && (turnActiveRef.current || buffered > 0.05);
      if (busy) lastActiveAtRef.current = now;
      // A short hangover after the turn ends covers the final drain tail so the
      // icon doesn't flicker and the audio session isn't churned (TASK-447).
      const isActive = speechActive(busy, now, lastActiveAtRef.current);
      if (!isActive) {
        setTurnActive(false);
        // Another pane's bot may still be speaking; its reply isn't over.
        if (!q.speaking) setLiveSpeech(false);
      }
      setSpeaking((prev) => {
        // Release the iOS audio session when TTS goes idle so it stops ducking
        // the user's music: pause the silent unlock AND suspend the output
        // pipeline (the playing MediaStream <audio> sink + running AudioContext
        // each hold the session even when silent — TASK-447). turn_start →
        // resumeOutput restores them before the next audio plays.
        if (prev && !isActive) {
          silentUnlockRef.current?.pause();
          arbiter.rest();
        }
        return prev === isActive ? prev : isActive;
      });
    }, 200);
    return () => clearInterval(tick);
  }, [active, getBufferedSeconds, arbiter, botId]);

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
        if (contextStopped(ctx) && !isSoundBlocked()) void ctx.resume();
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
      closeWs(); // the queue drops this socket's turns (TASK-3492)
      silentUnlockRef.current?.pause();
      // Leave the pipeline warm but release the iOS audio session, unless
      // another pane's reply still has the speaker.
      arbiter.rest();
      setError(null);
    });
    return () => { cancelled = true; };
  }, [active, voiceId, botId, userId, backendServerUrl, closeWs, arbiter]);

  useEffect(
    () => () => {
      // The output pipeline is app-shell-owned (TASK-454a, VoiceCallProvider) and
      // MUST outlive this page — do NOT shutdown/close it here, or navigating
      // between avatar/voice/chat would tear down the shared AudioContext (the
      // exact bug 454a fixes). Only close this hook's OWN per-page WS and release
      // the iOS audio session; rest() leaves the pipeline warm so the next
      // consumer (or a return to this page) resumes it without a rebuild.
      closeWs();
      if (servedRef.current) arbiter.rest();
      silentUnlockRef.current?.pause();
      silentUnlockRef.current = null;
    },
    [closeWs, arbiter],
  );

  const status: StreamingVoiceStatus = error ? "error" : speaking ? "speaking" : "idle";

  const getAnalyser = useCallback(
    () => outputRef.current?.outputAnalyser ?? null,
    [outputRef],
  );

  const getSpokenText = () => turnWordsRef.current.heard(getBufferedSeconds());
  return { status, error, speaking, turnActive, lockRefused, stop, prime, getAnalyser, getSpokenText };
}
