import { callComposerFinal, callComposerHearsDropped, callComposerKeepOnHangUp, callComposerTakeBack, useCallComposerHeld } from "./callComposer";
import { useCallEditsQueued } from "./chat/queuedEdit";
import useWebSocket, { ReadyState } from "react-use-websocket";
import { setCallActive as setResponseAudioCallActive } from "./chat/responseAudio/responseAudioStore";
import { stopPlaybackForCall } from "./chat/voice/stopPlaybackForCall";
import { COMPOSER_REVIEW_SECONDS, forgetRefusal, refuseSwitch, settleTypedText, useVoiceCallControls } from "./voiceCallControls";
import type { ClientVoiceEvent, ConversationPhase, ServerVoiceEvent, Speaker } from "@/lib/wire/voice";
import { emitCallAttachmentEvent, type CallAttachmentReport } from "./callAttachments";
import { randomUuid } from "@/lib/randomUuid";
import { useCallback, useEffect, useEffectEvent, useState, useRef } from "react";
import { useMicrophoneAccess } from "./useMicrophoneAccess";
import { base64DecodeOpus, base64EncodeOpus } from "./audioUtil";
import { useAudioProcessor } from "./useAudioProcessor";
import { useAvatarAnimations } from "./avatar/useAnimationCatalog";
import { normalizeHistoryPayload } from "./chat/history/normalize";
import useWakeLock from "./useWakeLock";
import { notify } from "@/lib/notifications/notify";
import { browserQuery, PAGE_ID } from "./callWindows/pageId";
import { toWsUrl } from "./useBackendServerUrl";
import { voiceDisconnectMessage, voiceStartupMessage } from "./voiceCallErrors";
import { CallReconnect, RECONNECT_FAILED } from "./callReconnect";
import { wordsNotSent } from "./callUnsentWords";
import { useCallSpeaker } from "./callSpeaker";
import { showCallMoved, useCallSwitch, type NextCallBot } from "./callSwitch";
import { isOpusHeaderPage } from "./opusStartupBuffer";
import { useChatStore } from "./chat/useChatStore";
import { useOrdinaryQueuedDeliveries } from "./chat/turns/ordinaryQueuedDeliveries";
import { getCurrentDisplayedThread } from "./chat/threads/currentDisplayedThread";
import { useVoiceCall } from "./VoiceCallContext";
import { type ShellInfo, shellInfo } from "@/lib/nativeShell";
import { type CallHandover, handsOverCalls, takeCallHandover } from "./nativeShell/callHandover";
import { useCallRoute } from "./nativeShell/callRoute";
import { analyserPeak, BARGE_IN_PREROLL_MS, type BargeInState, bargeInStep, CallGivenUp, handsFreeForThisCall, heldTalk, heldToSend, micGated, newBargeInState, PageAudioStopped, routeCancelsEcho } from "./nativeShell/handsFree";
import { dropPhoneCall, placePhoneCall } from "./nativeShell/phoneCall";
import { type CallAudioDiagnostics, callSocketNote } from "./callAudioDiagnostics";
import { isLikelyMobile as likelyMobile } from "./likelyMobile";
import { playEarcon } from "./nativeShell/earcons";

/** TASK-3461: how long a started call waits for its socket before dialling again, and how often. */
const SOCKET_OPEN_TIMEOUT_MS = 5_000;
const SOCKET_OPEN_RETRIES = 2;

/** The newest reply this page was told of, in any call: a reconnect tells the
 *  server, which knows then whether the last words had already gone out. */
let lastReplySeen: string | null = null;

/** Each word piece with the spaces it needs: one sent as a word gets its own. */
const withSpaces = (data: { delta: string; spaced?: unknown }) => (data.spaced === true ? data.delta : ` ${data.delta}`);

/** A reply began since the failure tone: a live voice telling the caller of it. */
let failureTold = false;

// TASK-2428: the realtime call engine (socket, session.update, mic, timer and
// VoiceCallContext wiring), owned by the app shell.

export interface VoiceCallEngineOptions {
  /** Bot the call is pinned to (callBot ?? selectedBot). */
  activeCallBot: string | null;
  selectedBot: string | null;
  userId: string | null | undefined;
  voice: string | null;
  voiceName: string | undefined;
  /** TASK-4523: the call bot's own speech speed; null follows its voice's. */
  speed: number | null;
  backendServerUrl: string | null;
  /** TASK-4241: the bot the call is asked to go on with, once its voice is known. */
  nextCallBot?: NextCallBot | null;
}

/**
 * Repaint `bot`'s chat store in place from canonical history. A plain module
 * function rather than an effect-owned timer, so hangup can start it and the
 * call host unmounting can't cancel it (TASK-2428). Rows go through the chat's
 * own normalizer: a stripped row unmounted the turn footer whenever a spoken
 * turn settled, shifting the layout.
 *
 * A call repaints from the conversation it speaks in (null: the ordinary chat),
 * and only while that one is on screen, so neither chat's words are drawn into
 * the other, even when the reply arrives after a switch.
 */
export async function syncCanonicalTimeline(
  bot: string,
  userId: string | null | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const thread = useVoiceCallControls.getState().callThread;
    const shown = () => useChatStore.getState().bots[bot]?.messages ?? [];
    // A message still waiting for the bot isn't saved, so history can't have it (TASK-4824).
    const queued = useOrdinaryQueuedDeliveries.getState().messages;
    const before = new Set(shown().filter(({ id, unsent }) => !unsent && queued[id!]?.botId !== bot).map((message) => message.id));
    const params = new URLSearchParams({ botId: bot, limit: "120", ...(thread && { session_id: thread }) });
    const anyUser = params.toString();
    if (userId) params.set("user_id", userId);
    let response = await fetchImpl(`/api/chat/history?${params.toString()}`, { cache: "no-store" });
    if (!response.ok && userId) {
      response = await fetchImpl(`/api/chat/history?${anyUser}`, { cache: "no-store" });
    }
    if (!response.ok) return false;
    const messages = normalizeHistoryPayload(await response.json()).messages;
    if (messages.length === 0) return false;
    if (getCurrentDisplayedThread(bot) !== thread) return false;
    // Rows that came over the stream since the request are newer than this reply,
    // such as the last line of a call saved as it hung up (TASK-4692).
    const saved = new Set(messages.map((message) => message.id));
    const arrived = shown().filter((message) => !before.has(message.id) && !saved.has(message.id));
    useChatStore.getState().setMessages(bot, [...messages, ...arrived]);
    return true;
  } catch {
    return false; // transient; the chat's own resync repairs it
  }
}

export function useVoiceCallEngine({ activeCallBot, selectedBot, userId, voice, voiceName, speed, backendServerUrl, nextCallBot = null }: VoiceCallEngineOptions) {
  const { setIsInCall, setCallBot, isAvatarVisible, outputAnalyserRef } = useVoiceCall();
  const bawthubConfig = { userId, voice, voiceName };
  const callThread = useVoiceCallControls((st) => st.callThread);
  // Latest selectedBot, read without re-capturing the pin mid-call.
  const selectedBotRef = useRef(selectedBot);
  useEffect(() => { selectedBotRef.current = selectedBot; }, [selectedBot]);
  const [isLikelyMobile, setIsLikelyMobile] = useState(false);
  const canonicalSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canonicalSyncInFlightRef = useRef(false);

  const scheduleCanonicalTimelineSync = useCallback((delayMs = 220) => {
    // Sync the CALL's bot (pinned), not whatever chat you're viewing — so a
    // post-turn refresh never clobbers the timeline of a different bot's chat
    // you navigated to mid-call.
    const syncBot = activeCallBot;
    if (!syncBot) return;
    if (canonicalSyncTimerRef.current) clearTimeout(canonicalSyncTimerRef.current);
    canonicalSyncTimerRef.current = setTimeout(async () => {
      if (canonicalSyncInFlightRef.current) return;
      canonicalSyncInFlightRef.current = true;
      try {
        await syncCanonicalTimeline(syncBot, bawthubConfig.userId);
      } finally {
        canonicalSyncInFlightRef.current = false;
      }
    }, delayMs);
  }, [activeCallBot, bawthubConfig.userId]);
  // Detect mobile-ish form factor once on mount via a queueMicrotask callback
  // so the setState happens off the synchronous effect body.
  useEffect(() => {
    queueMicrotask(() => {
      setIsLikelyMobile(likelyMobile());
    });
  }, []);
  // Call timer
  const [callDuration, setCallDuration] = useState(0);
  const resumeSecondsRef = useRef(0);
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  const { askMicrophoneAccess, releaseMicrophoneProbe } = useMicrophoneAccess();

  const [shouldConnect, setShouldConnect] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const savedReviewSeconds = useVoiceCallControls((st) => st.reviewSeconds);
  // TASK-4093: with review off the server sends at once; while a queued message
  // or a draft in the composer takes the words, a review gives them to this
  // window first, which listens for the send keyword itself (TASK-4094).
  const editingQueued = useCallEditsQueued(activeCallBot);
  const heldByComposer = useCallComposerHeld((st) => !!st.bot);
  const wordsGoHere = editingQueued || heldByComposer;
  const reviewSeconds = savedReviewSeconds || (wordsGoHere ? COMPOSER_REVIEW_SECONDS : 0);
  const sendKeyword = useVoiceCallControls((st) => (st.sendOnKeyword && !wordsGoHere ? st.sendKeyword : ""));
  const quietCheckSeconds = useVoiceCallControls((st) => st.quietCheckSeconds);
  // TASK-2951: a Bluetooth call mic (headset, car) carries narrowband call audio,
  // so the caller's own voice scores as "another voice"; skip the filter there.
  const voiceFilterSetting = useVoiceCallControls((st) => st.voiceFilter);
  const headsetMic = useVoiceCallControls((st) => st.headsetMic);
  const bluetoothRoute = useCallRoute((st) => st.current?.type === "bluetooth");
  // Hands-free keeps the phone's own mic, whatever the reply plays on.
  const phoneMic = useVoiceCallControls((st) => st.handsFree);
  const voiceFilter = voiceFilterSetting && !headsetMic && (!bluetoothRoute || phoneMic);
  // TASK-300 — explicit conversation phase from the server's state machine
  // (the `bawthub.conversation_state` event). This is the authoritative
  // signal for what the voice pipeline is doing. The status pill renders
  // directly from this — no intermediate mapping needed.
  const [conversationPhase, setConversationPhase] =
    useState<ConversationPhase>("listening");
  const [webSocketUrl, setWebSocketUrl] = useState<string | null>(null);
  useWakeLock(shouldConnect);

  useEffect(() => {
    return () => {
      if (canonicalSyncTimerRef.current) {
        clearTimeout(canonicalSyncTimerRef.current);
      }
    };
  }, []);

  // Call timer effect
  useEffect(() => {
    if (shouldConnect) {
      // setCallDuration(0) goes through queueMicrotask so it lives in a
      // callback rather than the effect body.
      queueMicrotask(() => setCallDuration(resumeSecondsRef.current));
      timerRef.current = setInterval(() => {
        setCallDuration(prev => prev + 1);
      }, 1000);
    } else {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    }

    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
    };
  }, [shouldConnect]);

  // The socket only opens once shouldConnect is set. Deferred into a callback (react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!backendServerUrl) return;
    queueMicrotask(() => setWebSocketUrl(`${toWsUrl(backendServerUrl)}/v1/realtime?page=${PAGE_ID}${browserQuery()}`));
  }, [backendServerUrl]);

  // Declare transport lifecycle refs before handing callbacks to the socket hook.
  const sessionConfiguredRef = useRef(false);
  const firstAudioReceivedRef = useRef(false);
  /** The voice, bot and conversation the server last had from this page. */
  const prevVoiceRef = useRef(voice);
  const prevSpeedRef = useRef(speed);
  const prevBotRef = useRef(activeCallBot);
  const prevCallThreadRef = useRef(callThread);
  const callStartingRef = useRef(false);
  const [isStartingCall, setIsStartingCall] = useState(false);
  const callRequestedRef = useRef(false);
  // TASK-3461: a fresh socket per stuck-open retry (a new URL makes the hook dial again).
  const [socketAttempt, setSocketAttempt] = useState(0);
  /** TASK-4199: the call goes on while its dropped connection is dialled again. */
  const [reconnecting, setReconnecting] = useState(false);
  const reconnectRef = useRef<CallReconnect | null>(null);
  const liveUpdateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The connection dropped: `over` says why the call ends, or null while it is dialled again. */
  const onDroppedRef = useRef<(over: string | null) => void>(() => {});
  /** The microphone stream's first pages, which every new connection needs first. */
  const opusHeadersRef = useRef<Uint8Array[]>([]);
  const hangUpRef = useRef<() => void>(() => {});
  /** TASK-4805: the iPhone call screen's call this one goes on from, until the server knows. */
  const handoverRef = useRef<CallHandover | null>(null);
  const { sendMessage: rawSendMessage, lastMessage, readyState, getWebSocket } = useWebSocket(
    webSocketUrl ? (socketAttempt ? `${webSocketUrl}&attempt=${socketAttempt}` : webSocketUrl) : null,
    {
      protocols: ["realtime"],
      onError: () => {
        // Browsers deliberately omit handshake details; onClose supplies the
        // close code/reason and displays the failure, without duplicate toasts.
        console.warn("[voice] WebSocket connection error", { url: webSocketUrl });
      },
      onClose: (event) => {
        if (!callRequestedRef.current) return; // Intentional hangup, not a failure.
        // A retry (or a new call) already replaced this socket; its close says
        // nothing about the one now dialling.
        if (event.target !== getWebSocket()) return;
        console.warn("[voice] WebSocket disconnected", { code: event.code, reason: event.reason });
        callSocketNote({ event: "closed", code: event.code, reason: event.reason });
        onDroppedRef.current(reconnectRef.current?.lost(event) ? null : voiceDisconnectMessage(event));
      },
    },
    shouldConnect
  );

  // TASK-3461: on the phone a started call's socket sometimes never opened (the
  // server never saw it) while the mic ran, so nothing was transcribed until the
  // caller hung up and called again. A socket not open within
  // SOCKET_OPEN_TIMEOUT_MS is dialled again; after the retries the call ends
  // with a notice instead of listening to nobody.
  // Connected once it has opened, until the call ends: a dropped connection
  // that is dialled again is still the same call.
  const [opened, setOpened] = useState(false);
  if (!shouldConnect ? opened : !opened && readyState === ReadyState.OPEN) setOpened(shouldConnect);
  useEffect(() => {
    useVoiceCallControls.setState({ callConnected: shouldConnect && opened });
    return () => useVoiceCallControls.setState({ callConnected: false });
  }, [shouldConnect, opened]);
  useEffect(() => () => useVoiceCallControls.setState({ callSession: null, callSwitch: null, turnFailed: false }), [shouldConnect]);
  useEffect(() => {
    if (!shouldConnect) {
      if (socketAttempt) queueMicrotask(() => setSocketAttempt(0));
      return;
    }
    if (readyState === ReadyState.OPEN) {
      if (socketAttempt) callSocketNote({ event: "open", attempt: socketAttempt });
      return;
    }
    const timer = setTimeout(() => {
      callSocketNote({ event: "stuck", attempt: socketAttempt, readyState });
      if (reconnectRef.current?.active) {
        reconnectRef.current.unanswered(); // until it gives up by itself
        return;
      }
      if (socketAttempt < SOCKET_OPEN_RETRIES) {
        setSocketAttempt(socketAttempt + 1);
        return;
      }
      const stuck = "The call couldn't connect to the voice server. Try calling again";
      useVoiceCallControls.setState({ callError: stuck });
      notify.error(stuck, { durationMs: 30_000, source: "voice" });
      hangUpRef.current();
    }, SOCKET_OPEN_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [shouldConnect, readyState, socketAttempt]);

  // Wrap sendMessage to track the last few sent messages for error diagnosis
  const lastSentRef = useRef<ClientVoiceEvent[]>([]);
  const sendMessage = useCallback(
    (event: ClientVoiceEvent) => {
      lastSentRef.current = [...lastSentRef.current.slice(-4), event];
      // Never queued: what a closed socket missed would reach the next one ahead of its setup.
      rawSendMessage(JSON.stringify(event), false);
    },
    [rawSendMessage]
  );

  const takeCallSwitch = useCallSwitch(nextCallBot, sendMessage);
  /** TASK-4740: the bot last picked by hand, until the call has moved. */
  const pickedBotRef = useRef<string | null>(null);
  const speaker = useCallSpeaker(sendMessage);
  useEffect(() => {
    if (!shouldConnect) speaker.forget("The call ended.");
  }, [shouldConnect, speaker]);
  const setSpeaker = useCallback(async (to: Speaker) => {
    if (!sessionConfiguredRef.current) throw new Error("The call is still connecting.");
    await speaker.set(to);
  }, [speaker]);
  /** TASK-4241: the server moved this call to another bot. The microphone, the
   *  connection and the words being said go on. */
  const callMoved = useCallback((switchId: string) => {
    const moved = takeCallSwitch(switchId);
    if (!moved) return;
    const from = prevBotRef.current;
    // The server has all of this already, so none of it is sent back.
    prevBotRef.current = moved.bot;
    prevVoiceRef.current = moved.voice;
    prevSpeedRef.current = moved.speed;
    prevCallThreadRef.current = moved.thread;
    if (liveUpdateTimerRef.current) { // a voice change for the bot that left
      clearTimeout(liveUpdateTimerRef.current);
      liveUpdateTimerRef.current = null;
      sessionConfiguredRef.current = true;
    }
    useVoiceCallControls.setState({ callThread: moved.thread });
    setCallBot(moved.bot);
    speaker.forget("The call moved to another bot first.");
    showCallMoved(moved.bot, from);
  }, [takeCallSwitch, setCallBot, speaker]);

  // On mobile, suppress mic input briefly when the first audio response arrives.
  // This gives the browser's echo cancellation time to calibrate and prevents
  // the bot's first words from being fed back through the mic.
  const micSuppressedUntilRef = useRef<number>(0);
  const isMutedRef = useRef(false);
  useEffect(() => { isMutedRef.current = isMuted; }, [isMuted]);
  // TASK-3383: hands-free has no echo cancelling (or only the iPhone's, which can leave some), so the mic is gated while the bot is heard;
  // TASK-3668: speech well above the learned echo opens it (barge-in) instead of being dropped.
  const phaseRef = useRef<ConversationPhase>("listening");
  useEffect(() => { phaseRef.current = conversationPhase; }, [conversationPhase]);
  const lastBotAudioAtRef = useRef(0);
  const outLevelBufRef = useRef<Float32Array<ArrayBuffer> | null>(null);
  /** The bot's voice as the gate was tuned on it; the mouth has its own timing (TASK-4808). */
  const gateAnalyserRef = useRef<AnalyserNode | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const micLevelBufRef = useRef<Float32Array<ArrayBuffer> | null>(null);
  const bargeInRef = useRef<BargeInState>(newBargeInState());
  const bargeInRouteRef = useRef<string | null>(null);
  const shellPlatformRef = useRef<ShellInfo["platform"] | undefined>(undefined);
  const callDiagnosticsRef = useRef<CallAudioDiagnostics | null>(null);
  const prerollRef = useRef<{ at: number; opus: Uint8Array }[]>([]);
  /** Hands-free gate: "open" (not gated), "gated" (drop/hold), or "barge" (caller talking over the bot; TASK-3668). */
  const handsFreeGate = useCallback((): "open" | "gated" | "barge" => {
    if (!useVoiceCallControls.getState().handsFree) return "open";
    const route = useCallRoute.getState().current;
    if ((route?.id ?? null) !== bargeInRouteRef.current) {
      // The speaker, the earpiece and a headset each echo differently.
      bargeInRouteRef.current = route?.id ?? null;
      bargeInRef.current = newBargeInState();
    }
    if (routeCancelsEcho(shellPlatformRef.current, route)) return "open";
    const analyser = gateAnalyserRef.current;
    let outLevel = 0;
    if (analyser) {
      if (outLevelBufRef.current?.length !== analyser.fftSize) outLevelBufRef.current = new Float32Array(analyser.fftSize);
      outLevel = analyserPeak(analyser, outLevelBufRef.current);
      if (outLevel > 0.003) lastBotAudioAtRef.current = Date.now();
    }
    const now = Date.now();
    if (!micGated(phaseRef.current === "speaking_tts", lastBotAudioAtRef.current, now)) {
      bargeInRef.current.openUntil = 0;
      bargeInRef.current.loudMs = null;
      return "open";
    }
    const mic = micAnalyserRef.current;
    if (!mic) return "gated";
    if (micLevelBufRef.current?.length !== mic.fftSize) micLevelBufRef.current = new Float32Array(mic.fftSize);
    const s = bargeInRef.current;
    const micLevel = analyserPeak(mic, micLevelBufRef.current);
    const wasOpen = now < s.openUntil;
    const open = bargeInStep(s, micLevel, outLevel, now);
    // While it's open nothing is held back.
    const held = wasOpen ? null : heldTalk(s, micLevel, now, open);
    if (open && !wasOpen) callDiagnosticsRef.current?.note({ talkOver: true, micLevel, outLevel, echoRatio: s.echoRatio, heldMs: held?.heldMs ?? 0 });
    else if (held) callDiagnosticsRef.current?.note({ talkOverHeld: true, ...held, outLevel, echoRatio: s.echoRatio });
    return open ? "barge" : "gated";
  }, []);

  const sendMicPage = useCallback(
    (page: Uint8Array) => sendMessage({ type: "input_audio_buffer.append", audio: base64EncodeOpus(page) }),
    [sendMessage]
  );
  const onOpusRecorded = useCallback(
    (opus: Uint8Array) => {
      const header = isOpusHeaderPage(opus);
      if (header) opusHeadersRef.current.push(opus.slice());
      if (!sessionConfiguredRef.current) return;
      const send = sendMicPage;
      // Muting suppresses speech, never the decoder's stream metadata.
      if (header) { send(opus); return; }
      if (isMutedRef.current || Date.now() < micSuppressedUntilRef.current) return;
      const gate = handsFreeGate();
      if (gate === "gated") {
        // Hold a short pre-roll so a barge-in keeps its first word.
        const now = Date.now();
        const held = prerollRef.current;
        held.push({ at: now, opus });
        while (held.length && now - held[0].at > BARGE_IN_PREROLL_MS) held.shift();
        return;
      }
      for (const page of heldToSend(prerollRef.current, gate, lastBotAudioAtRef.current)) send(page.opus);
      prerollRef.current = [];
      send(opus);
    },
    [sendMicPage, handsFreeGate]
  );

  const { setupAudio, startInput, silence, shutdownAudio, audioProcessor } =
    useAudioProcessor(onOpusRecorded, { mobileOptimized: isLikelyMobile });

  /** Resolves true only when this started a call (shouldConnect set). */
  const startCall = async (): Promise<boolean> => {
    if (shouldConnect || callStartingRef.current || !selectedBot || !bawthubConfig.userId) return false;
    const tappedAt = Date.now();
    callStartingRef.current = true;
    setIsStartingCall(true);
    try {
      if (!webSocketUrl) throw new Error("Voice connection is not ready yet. Try again");
      stopPlaybackForCall(); // before the mic opens (TASK-2937)
      const handsFree = await handsFreeForThisCall();
      const shell = await shellInfo();
      shellPlatformRef.current = shell?.platform;
      // Hands-free never opens the web mic: on the phone that alone starts call mode.
      const hasMicrophoneAccess = handsFree || await askMicrophoneAccess();
      if (!callStartingRef.current) return false; // Page left while permission was pending.
      if (!hasMicrophoneAccess) {
        throw new Error("Microphone access failed. Check the microphone permission (browser or app settings) and selected input");
      }
      opusHeadersRef.current = [];
      reconnectRef.current?.stop();
      const openAudio = () => setupAudio(handsFree, () => placePhoneCall(() => {
        // Hung up on the lock screen, car or headset before it connected.
        callStartingRef.current = false;
        shutdownAudio();
      }), tappedAt);
      await openAudio().catch((error) => {
        // TASK-4862: once more with new audio, in the phone call that is already up.
        if (!(error instanceof PageAudioStopped) || !callStartingRef.current) throw error;
        opusHeadersRef.current = [];
        return openAudio();
      });
      // The mic is this page's by now, and what it hears waits for the socket.
      handoverRef.current = callStartingRef.current && handsOverCalls(shell) ? await takeCallHandover() : null;
      if (!callStartingRef.current) {
        shutdownAudio(); // The host left first, so nothing else closes this mic.
        return false;
      }
      useVoiceCallControls.getState().setHandsFree(handsFree);
      outputAnalyserRef.current = audioProcessor.current?.mouthAnalyser ?? null;
      gateAnalyserRef.current = audioProcessor.current?.outputAnalyser ?? null;
      micAnalyserRef.current = handsFree ? audioProcessor.current?.micAnalyser ?? null : null;
      callDiagnosticsRef.current = audioProcessor.current?.diagnostics ?? null;
      bargeInRef.current = newBargeInState();
      prerollRef.current = [];
      callRequestedRef.current = true;
      // TASK-3794: a call moved here keeps its time, and stays muted or paused.
      const resume = useVoiceCallControls.getState().resume;
      resumeSecondsRef.current = resume?.seconds ?? 0;
      if (resume) {
        isMutedRef.current = resume.muted;
        setIsMuted(resume.muted);
        setIsPaused(resume.paused);
        speaker.resume(resume.speaker);
      }
      useVoiceCallControls.setState({ resume: null, callError: null });
      setShouldConnect(true);
      return true;
    } catch (error) {
      if (!callStartingRef.current) return false;
      callRequestedRef.current = false;
      shutdownAudio();
      outputAnalyserRef.current = null;
      // Hung up on the phone, whose own word of it comes a moment later.
      if (error instanceof CallGivenUp) return false;
      console.warn("[voice] Call startup failed", error);
      // One toast for repeated failed starts (e.g. tapping Call while the mic is refused).
      notify.error(voiceStartupMessage(error), { durationMs: 30_000, source: "voice", dedupeKey: "voice-startup" });
      return false;
    } finally {
      // Held through setupAudio() so the call's audio route never drops
      // between the permission probe and the recorder (TASK-2997).
      releaseMicrophoneProbe();
      if (!callRequestedRef.current) dropPhoneCall();
      callStartingRef.current = false;
      setIsStartingCall(false);
    }
  };

  const hangUp = () => {
    if (!shouldConnect) return;
    callRequestedRef.current = false;
    setShouldConnect(false);
    reconnectRef.current?.stop();
    setReconnecting(false);
    setIsPaused(false);
    setIsMuted(false);
    setConversationPhase("listening");
    firstAudioReceivedRef.current = false;
    sessionConfiguredRef.current = false;
    shutdownAudio();
    outputAnalyserRef.current = null;
    // Repaint the pinned call bot's thread from the canonical history in
    // place. TASK-2428: clearing the store here blanked the chat on hangup,
    // because nothing reloads a thread that is already on screen. Started
    // directly, not on the engine's timer: hangup unmounts the call host,
    // whose cleanup clears that timer.
    useVoiceCallControls.getState().clearLiveUserText();
    if (canonicalSyncTimerRef.current) clearTimeout(canonicalSyncTimerRef.current);
    if (activeCallBot) void syncCanonicalTimeline(activeCallBot, bawthubConfig.userId);
  };
  useEffect(() => { hangUpRef.current = hangUp; });

  /** The call is over without the caller hanging up. */
  const endDroppedCall = (message: string) => {
    callRequestedRef.current = false;
    reconnectRef.current?.stop();
    setReconnecting(false);
    callComposerKeepOnHangUp(); // what wasn't sent stays in the message box
    useVoiceCallControls.setState({ callError: message });
    notify.error(message, { durationMs: 30_000, source: "voice" });
    setShouldConnect(false);
    setIsPaused(false);
    setIsMuted(false);
    shutdownAudio();
    outputAnalyserRef.current = null;
    sessionConfiguredRef.current = false;
    firstAudioReceivedRef.current = false;
    useVoiceCallControls.getState().clearLiveUserText();
    scheduleCanonicalTimelineSync(80);
  };
  useEffect(() => {
    const reconnect = new CallReconnect({
      redial: () => setSocketAttempt((n) => n + 1),
      giveUp: () => onDroppedRef.current(RECONNECT_FAILED),
    });
    reconnectRef.current = reconnect;
    return () => reconnect.stop();
  }, []);

  /** TASK-4199: the connection dropped and is dialled again. The microphone,
   *  mute, pause and time go on; nothing said meanwhile is heard. */
  const holdCallForReconnect = () => {
    setReconnecting(true);
    speaker.dropped();
    sessionConfiguredRef.current = false;
    if (liveUpdateTimerRef.current) clearTimeout(liveUpdateTimerRef.current);
    prerollRef.current = [];
    audioProcessor.current?.words?.end(true); // the audio that arrived still plays
    const state = useVoiceCallControls.getState();
    const unsent = wordsNotSent(state, phaseRef.current);
    useVoiceCallControls.setState({
      liveUserText: unsent, heardUserText: unsent, heardItems: [], liveUserPartial: "", pendingSubmit: null, callSession: null, callSwitch: null,
    });
    phaseRef.current = "listening";
    setConversationPhase("listening");
  };
  useEffect(() => {
    onDroppedRef.current = (over) => (over === null ? holdCallForReconnect() : endDroppedCall(over));
  });

  // Sync isInCall with shouldConnect, and PIN the call bot. When a call starts
  // we capture whoever is selected right now; the pin holds until hangup so
  // navigating chats mid-call never switches the call. selectedBot is read via
  // ref so a mid-call navigation doesn't re-capture.
  useEffect(() => {
    setIsInCall(shouldConnect);
    setResponseAudioCallActive(shouldConnect);
    if (!shouldConnect) {
      useVoiceCallControls.getState().clearBotSpeech();
      const last = useVoiceCallControls.getState().voiceLine;
      if (last) setTimeout(() => useVoiceCallControls.getState().dropVoiceLines(last.id), 3000);
      useVoiceCallControls.getState().setDroppedUtterance(null);
      useVoiceCallControls.getState().setHandsFree(false);
    }
    setCallBot(shouldConnect ? selectedBotRef.current : null);
  }, [shouldConnect, setIsInCall, setCallBot]);

  // Cleanup audio processor on unmount
  useEffect(() => {
    return () => {
      callStartingRef.current = false;
      callRequestedRef.current = false;
      dropPhoneCall();
      shutdownAudio();
      outputAnalyserRef.current = null;
    };
  }, [shutdownAudio, outputAnalyserRef]);

  // Real close events are handled by onClose above. A cached CLOSED state
  // from a previous call must not tear down a newly requested connection.

  // Handle incoming messages, each once: the handler itself changes with the call's bot.
  const handledMessageRef = useRef<MessageEvent | null>(null);
  useEffect(() => {
    if (lastMessage === null || lastMessage === handledMessageRef.current) return;
    handledMessageRef.current = lastMessage;

    const data = JSON.parse(lastMessage.data) as ServerVoiceEvent;
    if (data.type === "response.audio.delta") {
      // On mobile, suppress mic for 2.5s when first audio arrives so echo
      // cancellation can calibrate before we send mic data.
      // Not hands-free: no browser echo cancelling there, and its own gate covers the first words (TASK-4338).
      if (isLikelyMobile && !firstAudioReceivedRef.current && !useVoiceCallControls.getState().handsFree) {
        firstAudioReceivedRef.current = true;
        micSuppressedUntilRef.current = Date.now() + 2500;
      }

      const opus = base64DecodeOpus(data.delta);
      const ap = audioProcessor.current;
      if (!ap) return;

      ap.decoder.postMessage(
        { command: "decode", pages: opus },
        [opus.buffer]
      );
    } else if (data.type === "error") {
      const err = data.error;
      const isWarning = err.type === "warning";
      if (!isWarning && reconnectRef.current?.active) {
        // The close that follows says whether the call goes on or ends.
        console.warn("[WS error] while reconnecting", err);
        return;
      }
      // Tone conveys severity now (NotificationItem renders a per-tone icon),
      // so the old manual ✖/⚠ prefix is dropped.
      const parts = [
        err.message,
        err.type ? `type: ${err.type}` : null,
        err.code ? `code: ${err.code}` : null,
      ].filter(Boolean).join(" | ");
      // Include details array if present (backend sends validation info here)
      const detailStr = Array.isArray(err.details) && err.details.length > 0
        ? `\nDetails: ${JSON.stringify(err.details)}`
        : "";
      // Show last sent message to help diagnose what triggered the error
      const lastSent = lastSentRef.current;
      const lastSentTypes = lastSent.map((event) => event.type);
      const context = lastSentTypes.length > 0
        ? `\nLast sent: [${lastSentTypes.join(", ")}]`
        : "";
      console.warn("[WS error]", err, "| last sent:", lastSent.slice(-2));
      // Preserve the old 30s auto-dismiss (ErrorMessages ERROR_TIMEOUT_SEC);
      // manual close is built into the notification host.
      const notifyFn = isWarning ? notify.warning : notify.error;
      notifyFn(parts + detailStr + context, { durationMs: 30_000, source: "voice" });
    } else if (data.type === "session.updated") {
      if (reconnectRef.current?.connected()) queueMicrotask(() => setReconnecting(false));
    } else if (data.type === "bawthub.call_resumed") {
      // Replies missed in the gap are accounted for: the next drop asks only about newer ones.
      const newest = typeof data.last_response === "string" ? data.last_response : null;
      if (newest !== lastReplySeen) audioProcessor.current?.words?.forgetHeard();
      lastReplySeen = newest;
      if (data.words_sent === true) useVoiceCallControls.getState().clearLiveUserText();
    } else if (data.type === "bawthub.call_switch_prepare") {
      useVoiceCallControls.setState({ callSwitch: { id: String(data.switch_id), bot: String(data.bot_id) } });
    } else if (data.type === "bawthub.call_switched") {
      // Picked by hand: whatever of the old bot is still playing stops too.
      if (pickedBotRef.current === data.bot_id) audioProcessor.current?.cutReply?.();
      pickedBotRef.current = null;
      callMoved(String(data.switch_id));
    } else if (data.type === "bawthub.call_switch_refused") {
      pickedBotRef.current = null;
      useVoiceCallControls.setState({ callSwitch: null });
      refuseSwitch(String(data.bot_id), String(data.reason));
    } else if (data.type === "bawthub.speaker") {
      speaker.told(data);
    } else if (data.type === "bawthub.words_waiting") {
      // Unsent again until the next response.created: a hang-up or redial keeps them.
      const text = String(data.text);
      useVoiceCallControls.setState({ liveUserText: text, heardUserText: text, heardItems: [], liveUserPartial: "" });
    } else if (data.type === "response.created") {
      if (typeof data.event_id === "string") lastReplySeen = data.event_id;
      failureTold = true;
      // The caller's turn is captured, so the live line clears.
      useVoiceCallControls.getState().replyBegan();
      // TASK-2863: a new reply replaces the spoken line.
      audioProcessor.current?.replyStarted?.();
      useVoiceCallControls.getState().clearBotSpeech();
    } else if (data.type === "bawthub.interrupted_by_vad") {
      // Talked over: the voice stops at once, the light on the last word heard.
      callDiagnosticsRef.current?.note({ replyCut: true });
      audioProcessor.current?.cutReply?.();
    } else if (data.type === "bawthub.voice_notice") {
      // Only words that definitely never got in come back, to where they were
      // typed or to the call bot's box; a queued or uncertain turn may still answer.
      if (data.refused === true) {
        useVoiceCallControls.getState().clearLiveUserText(); // one copy: a hang-up would add them again
        if (activeCallBot && data.unsent_text) callComposerTakeBack(activeCallBot, String(data.unsent_text));
      }
      if (data.failed === true) {
        failureTold = false;
        useVoiceCallControls.setState({ turnFailed: true });
        playEarcon("no-reply");
      }
      notify.warning(String(data.text), { source: "voice" });
    } else if (data.type === "bawthub.prompt_settled") {
      if (!settleTypedText(data.prompt_id, data.outcome) && data.outcome === "refused" && activeCallBot) callComposerTakeBack(activeCallBot, data.text);
    } else if (data.type === "bawthub.attachments_sent" || data.type === "bawthub.attachments_claimed") {
      emitCallAttachmentEvent(data);
    } else if (data.type === "bawthub.conversation_state") {
      // TASK-300 — authoritative pipeline phase drives the status pill
      // directly. No intermediate mapping; conversationPhase is rendered
      // as-is (listening / captured / waiting_llm / streaming_text /
      // speaking_tts).
      queueMicrotask(() => setConversationPhase(data.state));
      if (data.state === "waiting_llm") useVoiceCallControls.setState({ sentMessageId: data.user_message_id || null });
      // The failed turn is over once it is the caller's turn, or the bot, having
      // told of the failure, goes back to other work.
      if (data.state === "listening" || data.state === "captured" || (data.state === "waiting_llm" && failureTold)) {
        useVoiceCallControls.setState({ turnFailed: false });
      }
      // TASK-2785: leaving review ends it, whichever way it ended.
      if (data.state !== "review") useVoiceCallControls.getState().setPendingSubmit(null);
      // TASK-3031: a "Not sent" row stays until the next utterance goes on.
      if (data.state === "review" || data.state === "waiting_llm") useVoiceCallControls.getState().setDroppedUtterance(null);
    } else if (data.type === "bawthub.pending_submit") {
      const seconds = Number(data.seconds) || 0;
      // TASK-2990: after Edit the composer owns the caller's words, so the
      // utterance joins its draft and the server's copy is dropped.
      if (activeCallBot && callComposerFinal(activeCallBot, String(data.text ?? ""))) {
        sendMessage({ type: "bawthub.cancel_pending" });
        useVoiceCallControls.getState().clearLiveUserText();
        return;
      }
      useVoiceCallControls.getState().setPendingSubmit({
        text: String(data.text ?? ""),
        seconds,
        deadline: Date.now() + seconds * 1000,
        ...(typeof data.keyword === "string" && data.keyword ? { keyword: data.keyword } : {}),
      });
    } else if (data.type === "bawthub.utterance_dropped") {
      // TASK-3031: cleanup judged the words noise. They stay on the bar with
      // Send anyway until the next utterance is heard or the call ends.
      if (activeCallBot && callComposerHearsDropped(activeCallBot, String(data.text ?? ""))) return;
      useVoiceCallControls.getState().setDroppedUtterance(String(data.text ?? "") || null);
    } else if (data.type === "bawthub.utterance_discarded") {
      // TASK-2785: the server dropped the caller's utterance (cancelled, or
      // STT noise with no words); its live line goes too.
      useVoiceCallControls.getState().clearLiveUserText();
    } else if (data.type === "bawthub.transcription_partial") {
      // TASK-3527: CPU STT's live guess; display only, replaced as it changes.
      if (typeof data.text === "string") useVoiceCallControls.getState().setLiveUserPartial(data.text);
    } else if (data.type === "conversation.item.input_audio_transcription.delta") {
      // TASK-2428: the chat call shows the caller's words as they're heard.
      if (typeof data.delta === "string") useVoiceCallControls.getState().appendLiveUserText(withSpaces(data), String(data.item_id ?? ""));
    } else if (data.type === "conversation.item.input_audio_transcription.completed") {
      // TASK-4246: a live voice answered these lines itself or sent them to the bot. The app stream brings the saved
      // messages; what couldn't be saved goes to the message box, so it isn't lost.
      if (Array.isArray(data.item_ids)) useVoiceCallControls.getState().dropLiveUserItems(data.item_ids.map(String));
      if (typeof data.unsaved_text === "string" && data.unsaved_text && activeCallBot) {
        callComposerTakeBack(activeCallBot, data.unsaved_text);
        notify.warning("Something you said couldn't be saved to the chat. It's in the message box.", { source: "voice" });
      }
    } else if (data.type === "response.text.delta") {
      if (typeof data.delta === "string") {
        // Words without a line are the reply's own.
        const line = data.line_id && activeCallBot ? {
          id: data.line_id, bot: activeCallBot, tells: data.tells, at: data.began ?? Date.now() / 1000,
          answers: useVoiceCallControls.getState().heardItems.map(({ item }) => item),
        } : undefined;
        // TASK-3870: shown when its audio is heard, not when it arrives.
        const words = audioProcessor.current?.words;
        if (words) words.add(withSpaces(data), data.at, data.end, line);
        else useVoiceCallControls.getState().botWordHeard(withSpaces(data), line);
      }
      // TASK-299: the status pill is now driven by the explicit
      // `bawthub.conversation_state` phase (streaming_text), not inferred here.
    } else if (data.type === "response.audio.done") {
      audioProcessor.current?.words?.end();
      // A one-word reply needn't wait for more sound to follow it.
      audioProcessor.current?.outputWorklet?.port.postMessage({ type: "complete" });
      scheduleCanonicalTimelineSync(120);
    }
  }, [audioProcessor, isLikelyMobile, lastMessage, scheduleCanonicalTimelineSync, activeCallBot, sendMessage, callMoved, speaker]);

  // Send initial config on connect — only when readyState transitions to OPEN
  // Shared with text/streaming voice; the existing catalog-change effect below
  // still re-pushes updates to an already-connected legacy voice session.
  const { visible: avatarVisible, animations: animationCatalog } = useAvatarAnimations(isAvatarVisible);

  const prevReadyStateRef = useRef(readyState);
  // useEffectEvent captures the latest values of the closure variables without
  // adding them to the effect's dependency array — so the effect can re-fire
  // only on readyState transitions while still reading fresh config.
  const sendInitialSessionConfig = useEffectEvent(() => {
    const resuming = !!reconnectRef.current?.active;
    const handover = handoverRef.current;
    handoverRef.current = null;
    if (handover) {
      const text = handover.unsent_text;
      lastReplySeen = handover.last_response;
      useVoiceCallControls.setState({ liveUserText: text, heardUserText: text, heardItems: [], liveUserPartial: "" });
    }
    sendMessage({
      type: "session.update",
      session: {
        ...(handover && { resumed: handover }),
        ...(resuming && { resumed: { unsent_text: useVoiceCallControls.getState().liveUserText, last_response: lastReplySeen, heard_words: audioProcessor.current?.words?.heardWords() ?? null } }),
        voice: bawthubConfig.voice,
        voice_name: bawthubConfig.voiceName,
        user_id: bawthubConfig.userId,
        bot_id: activeCallBot,
        session_id: callThread,
        allow_recording: false,
        paused: isPaused,
        review_seconds: reviewSeconds,
        send_keyword: sendKeyword,
        quiet_check_seconds: quietCheckSeconds,
        voice_filter: voiceFilter,
        bot_speed: speed,
        tts_mode: true,
        speaker: speaker.connecting(),
        // TASK-214: hand the animation catalog + visibility signal to the
        // backend at connect time. animations get re-sent if the catalog
        // changes during the session (see effect below).
        animations: animationCatalog,
        avatar_visible: avatarVisible,
      },
    });
    sessionConfiguredRef.current = true;
    if (resuming) {
      for (const page of opusHeadersRef.current) sendMicPage(page);
      audioProcessor.current?.words?.newStream();
    }
    // OpusHead/OpusTags can arrive before the socket opens. Send them only
    // after session.update, then release the queued audio in original order.
    try {
      startInput();
      useVoiceCallControls.setState({ callSession: randomUuid() });
    } catch (error) {
      callRequestedRef.current = false;
      reconnectRef.current?.stop();
      setReconnecting(false);
      sessionConfiguredRef.current = false;
      setShouldConnect(false);
      shutdownAudio();
      outputAnalyserRef.current = null;
      notify.error(voiceStartupMessage(error), { durationMs: 30_000, source: "voice" });
    }
  });
  useEffect(() => {
    const wasOpen = prevReadyStateRef.current === ReadyState.OPEN;
    prevReadyStateRef.current = readyState;
    if (readyState !== ReadyState.OPEN || wasOpen) return;
    sendInitialSessionConfig();
  }, [readyState]);

  // TASK-214: when the avatar page mounts/unmounts mid-call, push the new
  // visibility flag to the backend so it can gate animation work in real
  // time. Suppressed before the initial session config has gone through.
  const prevAvatarVisibleRef = useRef(avatarVisible);
  const pushAvatarVisibility = useEffectEvent(() => {
    if (prevAvatarVisibleRef.current === avatarVisible) return;
    prevAvatarVisibleRef.current = avatarVisible;
    if (readyState !== ReadyState.OPEN) return;
    if (!sessionConfiguredRef.current) return;
    sendMessage({
      type: "session.update",
      session: {
        allow_recording: false,
        avatar_visible: avatarVisible,
      },
    });
  });
  useEffect(() => {
    pushAvatarVisibility();
  }, [avatarVisible, readyState]);

  // TASK-214: if the animation catalog changes mid-session (admin edits),
  // re-push it so the model sees fresh options on the next turn. Only sent
  // after initial session config has landed.
  const prevAnimCatalogJsonRef = useRef("");
  const pushAnimationCatalog = useEffectEvent(() => {
    const json = JSON.stringify(animationCatalog);
    if (prevAnimCatalogJsonRef.current === json) return;
    const wasEmpty = prevAnimCatalogJsonRef.current === "";
    prevAnimCatalogJsonRef.current = json;
    if (wasEmpty) return;  // initial load handled by the OPEN handler above
    if (readyState !== ReadyState.OPEN) return;
    if (!sessionConfiguredRef.current) return;
    sendMessage({
      type: "session.update",
      session: {
        allow_recording: false,
        animations: animationCatalog,
      },
    });
  });
  useEffect(() => {
    pushAnimationCatalog();
  }, [animationCatalog, readyState]);

  // Send pause state changes to backend — only when isPaused actually changes
  const prevPausedRef = useRef(isPaused);
  const pushPauseState = useEffectEvent(() => {
    if (prevPausedRef.current === isPaused) return;
    prevPausedRef.current = isPaused;
    if (readyState !== ReadyState.OPEN) return;
    sendMessage({
      type: "session.update",
      session: {
        allow_recording: false,
        paused: isPaused,
      },
    });
  });
  useEffect(() => {
    pushPauseState();
  }, [isPaused]);

  // TASK-2785: review-before-send seconds, saved per browser and pushed live.
  const prevReviewRef = useRef(reviewSeconds);
  const pushReviewSeconds = useEffectEvent(() => {
    if (prevReviewRef.current === reviewSeconds) return;
    prevReviewRef.current = reviewSeconds;
    if (readyState !== ReadyState.OPEN) return;
    sendMessage({
      type: "session.update",
      session: { allow_recording: false, review_seconds: reviewSeconds },
    });
  });
  useEffect(() => {
    pushReviewSeconds();
  }, [reviewSeconds]);

  // TASK-4094: the send keyword ("" sends after a pause), pushed live. After
  // the review seconds, which apply to words it lets go.
  const prevSendKeywordRef = useRef(sendKeyword);
  const pushSendKeyword = useEffectEvent(() => {
    if (prevSendKeywordRef.current === sendKeyword) return;
    prevSendKeywordRef.current = sendKeyword;
    if (readyState !== ReadyState.OPEN) return;
    sendMessage({
      type: "session.update",
      session: { allow_recording: false, send_keyword: sendKeyword },
    });
  });
  useEffect(() => {
    pushSendKeyword();
  }, [sendKeyword]);

  // TASK-2863: silence check-in, saved per browser and pushed live.
  const prevQuietRef = useRef(quietCheckSeconds);
  const pushQuietCheck = useEffectEvent(() => {
    if (prevQuietRef.current === quietCheckSeconds) return;
    prevQuietRef.current = quietCheckSeconds;
    if (readyState !== ReadyState.OPEN) return;
    sendMessage({
      type: "session.update",
      session: { allow_recording: false, quiet_check_seconds: quietCheckSeconds },
    });
  });
  useEffect(() => {
    pushQuietCheck();
  }, [quietCheckSeconds]);

  // TASK-2957: "Only my voice", saved per browser and pushed live.
  const prevVoiceFilterRef = useRef(voiceFilter);
  const pushVoiceFilter = useEffectEvent(() => {
    if (prevVoiceFilterRef.current === voiceFilter) return;
    prevVoiceFilterRef.current = voiceFilter;
    if (readyState !== ReadyState.OPEN) return;
    sendMessage({
      type: "session.update",
      session: { allow_recording: false, voice_filter: voiceFilter },
    });
  });
  useEffect(() => {
    pushVoiceFilter();
  }, [voiceFilter]);

  // TASK-4523: the bot's own reply speed; takes effect on the next reply.
  const pushSpeed = useEffectEvent(() => {
    if (prevSpeedRef.current === speed) return;
    prevSpeedRef.current = speed;
    if (readyState !== ReadyState.OPEN) return;
    sendMessage({
      type: "session.update",
      session: { allow_recording: false, bot_speed: speed },
    });
  });
  useEffect(() => {
    pushSpeed();
  }, [speed]);

  // The caller went private during the call: everything from here on belongs to
  // that conversation, which is never saved.
  const pushCallThread = useEffectEvent(() => {
    if (readyState !== ReadyState.OPEN) return;
    sendMessage({
      type: "session.update",
      session: { allow_recording: false, session_id: callThread },
    });
  });
  useEffect(() => {
    if (prevCallThreadRef.current === callThread) return;
    prevCallThreadRef.current = callThread;
    pushCallThread();
  }, [callThread]);

  // Live VOICE switch — debounce into a single session.update when the voice
  // changes mid-call (via the voice selector). The BOT is PINNED: it's keyed off
  // `activeCallBot`, which never changes on navigation, so botChanged can only
  // fire from the pin itself (connect/hangup), never from browsing chats. This
  // is what keeps the call on whoever you called ("always pinned").
  const pushLiveBotVoiceUpdate = useEffectEvent(() => {
    const voiceChanged = prevVoiceRef.current !== bawthubConfig.voice;
    const botChanged = prevBotRef.current !== activeCallBot;
    prevVoiceRef.current = bawthubConfig.voice;
    prevBotRef.current = activeCallBot;
    if (!voiceChanged && !botChanged) return;
    if (readyState !== ReadyState.OPEN) return;

    // Suppress audio immediately
    sessionConfiguredRef.current = false;
    // Clear any pending update so we only send one
    if (liveUpdateTimerRef.current) clearTimeout(liveUpdateTimerRef.current);
    liveUpdateTimerRef.current = setTimeout(() => {
      sendMessage({
        type: "session.update",
        session: {
          bot_id: activeCallBot,
          voice: bawthubConfig.voice,
          voice_name: bawthubConfig.voiceName,
          allow_recording: false,
          tts_mode: true,
        },
      });
      // Re-enable audio after backend has had time to process
      liveUpdateTimerRef.current = setTimeout(() => { sessionConfiguredRef.current = true; }, 500);
    }, 50);
  });
  useEffect(() => {
    pushLiveBotVoiceUpdate();
  }, [bawthubConfig.voice, bawthubConfig.voiceName, activeCallBot, readyState]);

  // TASK-300 Send now: end-of-turn + submit, bypassing VAD pause detection.
  // Returns false when the client-side double-tap gate drops the press.
  const sendNow = useCallback(() => {
    if ((conversationPhase !== "listening" && conversationPhase !== "review") || readyState !== ReadyState.OPEN) return false;
    useVoiceCallControls.getState().setPendingSubmit(null);
    sendMessage({ type: "bawthub.force_response" });
    // Optimistic: show "Heard you…" immediately; the server's
    // bawthub.conversation_state event confirms/corrects shortly after.
    setConversationPhase("captured");
    return true;
  }, [conversationPhase, readyState, sendMessage]);

  // TASK-2785: discard the utterance waiting in review. The server ignores
  // a cancel that arrives after it already sent, and its phase event wins.
  const cancelPending = useCallback(() => {
    if (conversationPhase !== "review" || readyState !== ReadyState.OPEN) return false;
    sendMessage({ type: "bawthub.cancel_pending" });
    useVoiceCallControls.getState().setPendingSubmit(null);
    useVoiceCallControls.getState().clearLiveUserText();
    setConversationPhase("listening");
    return true;
  }, [conversationPhase, readyState, sendMessage]);

  // TASK-3883: drop what was heard so far, while speaking or settling. The
  // server also drops late words for speech from before the press.
  const startOver = useCallback(() => {
    if (reconnecting && readyState !== ReadyState.OPEN) {
      useVoiceCallControls.getState().clearLiveUserText(); // no server holds a copy to drop
      return true;
    }
    if ((conversationPhase !== "listening" && conversationPhase !== "captured") || readyState !== ReadyState.OPEN) return false;
    sendMessage({ type: "bawthub.start_over" });
    useVoiceCallControls.getState().clearLiveUserText();
    setConversationPhase("listening");
    return true;
  }, [conversationPhase, reconnecting, readyState, sendMessage]);

  // TASK-2785: Stop talking. The server ends the reply if it is still sending
  // it; what has already arrived is silenced here, connected or not.
  const stopTalking = useCallback(() => {
    const sending = readyState === ReadyState.OPEN && (conversationPhase === "speaking_tts" || conversationPhase === "streaming_text");
    if (!sending && !useVoiceCallControls.getState().botHeard) return false;
    if (sending) sendMessage({ type: "bawthub.interrupt" });
    audioProcessor.current?.cutReply?.();
    return true;
  }, [conversationPhase, readyState, sendMessage, audioProcessor]);

  const switchBot = useCallback((bot: string) => {
    if (!sessionConfiguredRef.current || readyState !== ReadyState.OPEN) {
      refuseSwitch(bot, "connecting");
      return;
    }
    forgetRefusal();
    pickedBotRef.current = bot;
    sendMessage({ type: "bawthub.call_switch_request", bot_id: bot });
  }, [readyState, sendMessage]);

  // TASK-2785: RMS of the caller's mic, scaled to 0–1 for the level meter.
  const micBufferRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const micLevel = useCallback(() => {
    const analyser = audioProcessor.current?.micAnalyser;
    if (!analyser) return 0;
    if (micBufferRef.current?.length !== analyser.fftSize) micBufferRef.current = new Uint8Array(analyser.fftSize);
    const buf = micBufferRef.current;
    analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) {
      const v = (buf[i] - 128) / 128;
      sum += v * v;
    }
    return Math.min(1, Math.sqrt(sum / buf.length) * 4);
  }, [audioProcessor]);

  // TASK-2428: a message typed during a call goes through the call's own
  // text-prompt path, so the server keeps one turn in flight and speaks the
  // reply once. False when no call socket is open (caller sends normally).
  const sendText = useCallback((text: string, { attachments = true, promptId }: { attachments?: boolean | string[]; promptId?: string } = {}) => {
    const prompt = text.trim();
    if (!prompt || !shouldConnect || readyState !== ReadyState.OPEN) return false;
    sendMessage({ type: "bawthub.text_prompt", text: prompt, attachments, ...(promptId && { prompt_id: promptId }) });
    setConversationPhase("waiting_llm");
    return true;
  }, [shouldConnect, readyState, sendMessage]);

  // TASK-3867: an attachment in the message box, for the caller's next words.
  const sendAttachment = useCallback((report: CallAttachmentReport) => {
    if (!sessionConfiguredRef.current || readyState !== ReadyState.OPEN) return false;
    sendMessage({ type: "bawthub.attachment", ...report });
    return true;
  }, [readyState, sendMessage]);

  return {
    callDuration,
    setSpeaker,
    shouldConnect,
    isStartingCall,
    reconnecting,
    isPaused,
    setIsPaused,
    isMuted,
    setIsMuted,
    conversationPhase,
    transportReady: webSocketUrl !== null,
    startCall,
    hangUp,
    silence,
    sendNow,
    sendText,
    sendAttachment,
    cancelPending,
    startOver,
    stopTalking,
    switchBot,
    micLevel,
  };
}
