import { callComposerFinal, callComposerHearsDropped, callComposerKeepOnHangUp, useCallComposerHeld } from "./callComposer";
import { useCallEditsQueued } from "./chat/queuedEdit";
import useWebSocket, { ReadyState } from "react-use-websocket";
import { setCallActive as setResponseAudioCallActive } from "./chat/responseAudio/responseAudioStore";
import { stopPlaybackForCall } from "./chat/voice/stopPlaybackForCall";
import { DEFAULT_REVIEW_SECONDS, restoreTypedTextOnRefusal, settleTypedTextAdmitted, useVoiceCallControls } from "./voiceCallControls";
import { emitCallAttachmentEvent, type CallAttachmentEvent, type CallAttachmentReport } from "./callAttachments";
import { randomUuid } from "@/lib/randomUuid";
import { useCallback, useEffect, useEffectEvent, useState, useMemo, useRef } from "react";
import { useMicrophoneAccess } from "./useMicrophoneAccess";
import { base64DecodeOpus, base64EncodeOpus } from "./audioUtil";
import { useAudioProcessor } from "./useAudioProcessor";
import type { HealthStatus } from "./voiceHealth";
import { canStartRealtimeVoice, voiceModeForBlockedCall } from "./voiceHealth";
import { useAvatarAnimations } from "./avatar/useAnimationCatalog";
import { ChatMessage, compressChatHistory, voiceHistoryMessage } from "./chatHistory";
import { normalizeHistoryPayload } from "./chat/history/normalize";
import useWakeLock from "./useWakeLock";
import { notify } from "./notifications";
import { PAGE_ID } from "./callWindows/pageId";
import { toWsUrl } from "./useBackendServerUrl";
import { voiceDisconnectMessage, voiceStartupMessage } from "./voiceCallErrors";
import { isOpusHeaderPage } from "./opusStartupBuffer";
import { useChatStore } from "./chat/useChatStore";
import { getCurrentDisplayedThread } from "./chat/threads/currentDisplayedThread";
import { fetchTurnLogs, type TurnLogRecord } from "./chat/turnLogs";
import { useVoiceCall } from "./VoiceCallContext";
import { interruptAvatarSpeech } from "./avatar/live/liveAvatarSink";
import { useCallRoute } from "./nativeShell/callRoute";
import { analyserPeak, BARGE_IN_PREROLL_MS, type BargeInState, bargeInStep, handsFreeForThisCall, heldToSend, micGated, newBargeInState } from "./nativeShell/handsFree";
import { type CallAudioDiagnostics, callSocketNote } from "./callAudioDiagnostics";
import { isLikelyMobile as likelyMobile } from "./likelyMobile";

/** TASK-3461: how long a started call waits for its socket before dialling again, and how often. */
const SOCKET_OPEN_TIMEOUT_MS = 5_000;
const SOCKET_OPEN_RETRIES = 2;

// TASK-2428: the realtime call engine (socket, session.update, mic, timer and
// VoiceCallContext wiring), extracted from the retired voice page so the app shell can
// own the call independently of the voice page UI.

export type ConversationPhase =
  | "listening"
  | "captured"
  // TASK-2785: the finished utterance waits on screen before it is sent.
  | "review"
  | "waiting_llm"
  | "streaming_text"
  | "speaking_tts";

export interface VoiceCallEngineOptions {
  /** Bot the call is pinned to (callBot ?? selectedBot). */
  activeCallBot: string | null;
  selectedBot: string | null;
  userId: string | null | undefined;
  voice: string | null;
  voiceName: string | undefined;
  backendServerUrl: string | null;
  /** Voice page not on screen: skip page-only loads (voices, history, health). */
  minimized: boolean;
}

interface HistoryRecord {
  role?: string;
  content?: string | null;
  author?: unknown;
}

/**
 * Store rows from a history payload through the chat's own normalizer, so a
 * call's repaint keeps each turn's model, usage, reasoning, tools and
 * attachments. A stripped row unmounted the turn footer and stats whenever a
 * spoken turn settled, shifting the chat layout (TASK-2428 C).
 */
function extractStoreMessagesFromHistoryPayload(payload: unknown) {
  return normalizeHistoryPayload(payload).messages;
}

function mapHistoryRecordsToChatMessages(messages: HistoryRecord[]): ChatMessage[] {
  return messages.flatMap((message) => {
    const mapped = voiceHistoryMessage(message);
    return mapped ? [mapped] : [];
  });
}

function extractChatMessagesFromHistoryPayload(payload: unknown): ChatMessage[] {
  if (Array.isArray(payload)) {
    return mapHistoryRecordsToChatMessages(payload as HistoryRecord[]);
  }
  if (payload && typeof payload === "object" && Array.isArray((payload as { messages?: unknown }).messages)) {
    return mapHistoryRecordsToChatMessages((payload as { messages: HistoryRecord[] }).messages);
  }
  return [];
}

function mapTurnLogsToChatMessages(turns: TurnLogRecord[]): ChatMessage[] {
  const expanded: ChatMessage[] = [];
  const chronological = [...turns].reverse();

  for (const turn of chronological) {
    const userPrompt = (turn.user_prompt || "").trim();
    const responsePreview = (turn.response_preview || "").trim();

    if (userPrompt) {
      expanded.push({ role: "user", content: userPrompt });
    }
    if (responsePreview) {
      expanded.push({ role: "assistant", content: responsePreview });
    }
  }

  return expanded;
}

/**
 * Repaint `bot`'s chat store in place from canonical history. A plain module
 * function rather than an effect-owned timer, so hangup can start it and the
 * call host unmounting can't cancel it (TASK-2428). The voice transcript's
 * in-flight bubble refs are untouched: history can arrive between spoken words.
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
    const params = new URLSearchParams({ botId: bot, limit: "120", ...(thread && { session_id: thread }) });
    const anyUser = params.toString();
    if (userId) params.set("user_id", userId);
    let response = await fetchImpl(`/api/chat/history?${params.toString()}`, { cache: "no-store" });
    if (!response.ok && userId) {
      response = await fetchImpl(`/api/chat/history?${anyUser}`, { cache: "no-store" });
    }
    if (!response.ok) return false;
    const messages = extractStoreMessagesFromHistoryPayload(await response.json());
    if (messages.length === 0) return false;
    if (getCurrentDisplayedThread(bot) !== thread) return false;
    useChatStore.getState().setMessages(bot, messages);
    return true;
  } catch {
    return false; // transient; the chat's own resync repairs it
  }
}

export function useVoiceCallEngine({ activeCallBot, selectedBot, userId, voice, voiceName, backendServerUrl, minimized }: VoiceCallEngineOptions) {
  const { setIsInCall, setCallBot, isAvatarVisible, outputAnalyserRef, aiSpeakingRef } = useVoiceCall();
  const bawthubConfig = { userId, voice, voiceName };
  const [rawChatHistory, setRawChatHistory] = useState<ChatMessage[]>([]);
  const voiceNoticeRef = useRef(false);
  const chatHistory = compressChatHistory(rawChatHistory);
  // Never relabel the previous bot's transcript while the next history loads.
  const [historyBot, setHistoryBot] = useState(activeCallBot);
  if (historyBot !== activeCallBot) {
    setHistoryBot(activeCallBot);
    setRawChatHistory([]);
  }
  const callThread = useVoiceCallControls((st) => st.callThread);
  // Latest selectedBot, read without re-capturing the pin mid-call.
  const selectedBotRef = useRef(selectedBot);
  useEffect(() => { selectedBotRef.current = selectedBot; }, [selectedBot]);
  const [isLikelyMobile, setIsLikelyMobile] = useState(false);
  const [isConnectWarmup, setIsConnectWarmup] = useState(false);
  const forceNewMessageByRoleRef = useRef<Record<"user" | "assistant", boolean>>({
    user: false,
    assistant: false,
  });
  const liveVoiceMessageIdRef = useRef<Record<"user" | "assistant", string | null>>({
    user: null,
    assistant: null,
  });
  const liveVoiceMessageSeqRef = useRef(0);
  // TASK-2785: remove the caller's unsent words from the call transcript; the
  // next utterance starts a fresh caller line.
  const dropLiveUserLine = useCallback(() => {
    useVoiceCallControls.getState().clearLiveUserText();
    if (!liveVoiceMessageIdRef.current.user) return;
    liveVoiceMessageIdRef.current.user = null;
    setRawChatHistory((prev) => (prev.at(-1)?.role === "user" ? prev.slice(0, -1) : prev));
  }, []);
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

  const { microphoneAccess, askMicrophoneAccess, releaseMicrophoneProbe } = useMicrophoneAccess();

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
  const reviewSeconds = savedReviewSeconds || (wordsGoHere ? DEFAULT_REVIEW_SECONDS : 0);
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
  const speechRate = useVoiceCallControls((st) => st.speechRate);
  // TASK-300 — explicit conversation phase from the server's state machine
  // (the `bawthub.conversation_state` event). This is the authoritative
  // signal for what the voice pipeline is doing. The status pill renders
  // directly from this — no intermediate mapping needed.
  const [conversationPhase, setConversationPhase] =
    useState<ConversationPhase>("listening");
  const useLiteRendering = isLikelyMobile && shouldConnect && isConnectWarmup;
  const [webSocketUrl, setWebSocketUrl] = useState<string | null>(null);
  const [healthStatus, setHealthStatus] = useState<HealthStatus | null>(null);
  const previousShouldConnectRef = useRef(shouldConnect);
  useEffect(() => {
    if (!selectedBot || shouldConnect || minimized) return;
    let cancelled = false;
    // seed the voice view from it immediately to avoid a redundant fetch.
    const storeMessages = useChatStore.getState().bots[selectedBot]?.messages;
    if (storeMessages && storeMessages.length > 0) {
      const mapped: ChatMessage[] = storeMessages.flatMap((m) => {
        const mapped = voiceHistoryMessage(m);
        return mapped ? [mapped] : [];
      });
      if (mapped.length > 0) {
        // Defer through queueMicrotask to keep react-hooks/set-state-in-effect
        // happy (the setState happens in a callback, not the effect body).
        queueMicrotask(() => { if (!cancelled) setRawChatHistory(mapped); });
        return () => { cancelled = true; };
      }
    }

    const loadVoiceHistory = async () => {
      const historyLimit = "120";

      try {
        const params = new URLSearchParams({
          botId: selectedBot,
          limit: historyLimit,
        });
        if (bawthubConfig.userId) {
          params.set("user_id", bawthubConfig.userId);
        }

        let usedUserFilter = Boolean(bawthubConfig.userId);
        let response = await fetch(`/api/chat/history?${params.toString()}`);
        if (!response.ok && bawthubConfig.userId) {
          const fallbackParams = new URLSearchParams({
            botId: selectedBot,
            limit: historyLimit,
          });
          response = await fetch(`/api/chat/history?${fallbackParams.toString()}`);
          usedUserFilter = false;
        }

        if (!response.ok) {
          // Keep existing history on transient fetch failures.
          return;
        }

        let historyPayload: unknown = await response.json();
        if (usedUserFilter && bawthubConfig.userId) {
          const filteredMessages = extractChatMessagesFromHistoryPayload(historyPayload);
          if (filteredMessages.length === 0) {
            const fallbackParams = new URLSearchParams({
              botId: selectedBot,
              limit: historyLimit,
            });
            const fallbackResponse = await fetch(`/api/chat/history?${fallbackParams.toString()}`);
            if (fallbackResponse.ok) {
              historyPayload = await fallbackResponse.json();
              usedUserFilter = false;
            }
          }
        }

        let mappedMessages = extractChatMessagesFromHistoryPayload(historyPayload);

        if (mappedMessages.length === 0) {
          const turnLogParams = new URLSearchParams({
            bot_id: selectedBot,
            limit: historyLimit,
          });
          if (usedUserFilter && bawthubConfig.userId) {
            turnLogParams.set("user_id", bawthubConfig.userId);
          }

          let turns = await fetchTurnLogs(turnLogParams);
          // Fall back to the unfiltered log only when the user-filtered one is
          // unavailable or empty.
          if ((!turns || turns.length === 0) && usedUserFilter && bawthubConfig.userId) {
            turns = await fetchTurnLogs(new URLSearchParams({ bot_id: selectedBot, limit: historyLimit }));
            if (turns) usedUserFilter = false;
          }
          if (turns) mappedMessages = mapTurnLogsToChatMessages(turns);
        }

        if (!cancelled) {
          setRawChatHistory(mappedMessages);
          const storeReady = useChatStore.getState().bots[selectedBot]?.messages;
          const canonicalStoreMessages = extractStoreMessagesFromHistoryPayload(historyPayload);
          if (!getCurrentDisplayedThread(selectedBot) && !storeReady?.length && canonicalStoreMessages.length > 0) {
            useChatStore.getState().setMessages(selectedBot, canonicalStoreMessages);
          }
        }
      } catch {
        // Keep existing history on transient fetch/parsing failures.
      }
    };

    void loadVoiceHistory();

    return () => {
      cancelled = true;
    };
  }, [selectedBot, shouldConnect, bawthubConfig.userId, minimized]);

  useWakeLock(shouldConnect);

  useEffect(() => {
    return () => {
      if (canonicalSyncTimerRef.current) {
        clearTimeout(canonicalSyncTimerRef.current);
      }
    };
  }, []);

  // Determine who is speaking based on chat history
  const speakingState = useMemo(() => {
    if (chatHistory.length === 0) return { ai: false, user: false };

    const lastMsg = chatHistory[chatHistory.length - 1];
    // Check if the message is still being typed (recent activity)
    return {
      ai: lastMsg.role === "assistant",
      user: lastMsg.role === "user",
    };
  }, [chatHistory]);

  useEffect(() => {
    if (!shouldConnect) {
      queueMicrotask(() => setIsConnectWarmup(false));
      return;
    }
    queueMicrotask(() => setIsConnectWarmup(true));
    const timer = setTimeout(() => setIsConnectWarmup(false), 4000);
    return () => clearTimeout(timer);
  }, [shouldConnect]);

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

  useEffect(() => {
    if (previousShouldConnectRef.current === shouldConnect) {
      return;
    }

    window.dispatchEvent(new Event(shouldConnect ? "app:nav-hide" : "app:nav-show"));
    previousShouldConnectRef.current = shouldConnect;
  }, [shouldConnect]);

  // The call transport URL is needed even when minimized (a call started from
  // chat mounts the engine minimized); the socket only opens once
  // shouldConnect is set. Deferred into a callback (react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!backendServerUrl) return;
    queueMicrotask(() => setWebSocketUrl(`${toWsUrl(backendServerUrl)}/v1/realtime?page=${PAGE_ID}`));
  }, [backendServerUrl]);

  // Check backend health (voice page only).
  useEffect(() => {
    if (!backendServerUrl || minimized) return;

    const checkHealth = async () => {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3000);

        const response = await fetch(`${backendServerUrl}/v1/health`, {
          signal: controller.signal,
        });

        clearTimeout(timeoutId);
        if (!response.ok) {
          setHealthStatus({ connected: "yes_request_fail", ok: false });
          return;
        }
        const data = await response.json();
        data["connected"] = "yes_request_ok";
        // Only a blocked call needs to know which voice shape is installed.
        if (!canStartRealtimeVoice(data)) data["voice_mode"] = await voiceModeForBlockedCall();
        setHealthStatus(data);
      } catch {
        setHealthStatus({ connected: "no", ok: false });
      }
    };

    checkHealth();
  }, [backendServerUrl, minimized]);

  // Declare transport lifecycle refs before handing callbacks to the socket hook.
  const sessionConfiguredRef = useRef(false);
  const firstAudioReceivedRef = useRef(false);
  const callStartingRef = useRef(false);
  const [isStartingCall, setIsStartingCall] = useState(false);
  const callRequestedRef = useRef(false);
  // TASK-3461: a fresh socket per stuck-open retry (a new URL makes the hook dial again).
  const [socketAttempt, setSocketAttempt] = useState(0);
  const onConnectButtonPressRef = useRef<() => Promise<boolean>>(async () => false);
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
        callRequestedRef.current = false;
        console.warn("[voice] WebSocket disconnected", { code: event.code, reason: event.reason });
        callComposerKeepOnHangUp(); // the call dropped; what wasn't sent stays in the message box
        useVoiceCallControls.setState({ callError: voiceDisconnectMessage(event) });
        notify.error(voiceDisconnectMessage(event), { durationMs: 30_000, source: "voice" });
        setShouldConnect(false);
        setIsPaused(false);
        setIsMuted(false);
        shutdownAudio();
        outputAnalyserRef.current = null;
        sessionConfiguredRef.current = false;
        firstAudioReceivedRef.current = false;
        liveVoiceMessageIdRef.current = { user: null, assistant: null };
        useVoiceCallControls.getState().clearLiveUserText();
        scheduleCanonicalTimelineSync(80);
      },
    },
    shouldConnect
  );

  // TASK-3461: on the phone a started call's socket sometimes never opened (the
  // server never saw it) while the mic ran, so nothing was transcribed until the
  // caller hung up and called again. A socket not open within
  // SOCKET_OPEN_TIMEOUT_MS is dialled again; after the retries the call ends
  // with a notice instead of listening to nobody.
  useEffect(() => {
    useVoiceCallControls.setState({ callConnected: shouldConnect && readyState === ReadyState.OPEN });
    return () => useVoiceCallControls.setState({ callConnected: false, callSession: null });
  }, [shouldConnect, readyState]);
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
      if (socketAttempt < SOCKET_OPEN_RETRIES) {
        setSocketAttempt(socketAttempt + 1);
        return;
      }
      const stuck = "The call couldn't connect to the voice server. Try calling again";
      useVoiceCallControls.setState({ callError: stuck });
      notify.error(stuck, { durationMs: 30_000, source: "voice" });
      void onConnectButtonPressRef.current();
    }, SOCKET_OPEN_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [shouldConnect, readyState, socketAttempt]);

  // Wrap sendMessage to track the last few sent messages for error diagnosis
  const lastSentRef = useRef<string[]>([]);
  const sendMessage = useCallback(
    (msg: string) => {
      lastSentRef.current = [...lastSentRef.current.slice(-4), msg];
      rawSendMessage(msg);
    },
    [rawSendMessage]
  );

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
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const micLevelBufRef = useRef<Float32Array<ArrayBuffer> | null>(null);
  const bargeInRef = useRef<BargeInState>(newBargeInState());
  const bargeInRouteRef = useRef<string | null>(null);
  const callDiagnosticsRef = useRef<CallAudioDiagnostics | null>(null);
  const prerollRef = useRef<{ at: number; opus: Uint8Array }[]>([]);
  /** Hands-free gate: "open" (not gated), "gated" (drop/hold), or "barge" (caller talking over the bot; TASK-3668). */
  const handsFreeGate = useCallback((): "open" | "gated" | "barge" => {
    if (!useVoiceCallControls.getState().handsFree) return "open";
    const analyser = outputAnalyserRef.current;
    let outLevel = 0;
    if (analyser) {
      if (outLevelBufRef.current?.length !== analyser.fftSize) outLevelBufRef.current = new Float32Array(analyser.fftSize);
      outLevel = analyserPeak(analyser, outLevelBufRef.current);
      if (outLevel > 0.003) lastBotAudioAtRef.current = Date.now();
    }
    const now = Date.now();
    if (!micGated(phaseRef.current === "speaking_tts", lastBotAudioAtRef.current, now)) {
      bargeInRef.current.openUntil = 0;
      bargeInRef.current.loudSince = null;
      return "open";
    }
    const mic = micAnalyserRef.current;
    if (!mic) return "gated";
    if (micLevelBufRef.current?.length !== mic.fftSize) micLevelBufRef.current = new Float32Array(mic.fftSize);
    const route = useCallRoute.getState().current?.id ?? null;
    if (route !== bargeInRouteRef.current) {
      // The speaker, the earpiece and a headset each echo differently.
      bargeInRouteRef.current = route;
      bargeInRef.current = newBargeInState();
    }
    const s = bargeInRef.current;
    const micLevel = analyserPeak(mic, micLevelBufRef.current);
    const wasOpen = now < s.openUntil;
    const open = bargeInStep(s, micLevel, outLevel, now);
    if (open && !wasOpen) callDiagnosticsRef.current?.note({ talkOver: true, micLevel, outLevel, echoRatio: s.echoRatio });
    return open ? "barge" : "gated";
  }, [outputAnalyserRef]);

  const onOpusRecorded = useCallback(
    (opus: Uint8Array) => {
      if (!sessionConfiguredRef.current) return;
      // Muting suppresses speech, never the decoder's stream metadata.
      const send = (page: Uint8Array) => sendMessage(
        JSON.stringify({
          type: "input_audio_buffer.append",
          audio: base64EncodeOpus(page),
        })
      );
      if (isOpusHeaderPage(opus)) { send(opus); return; }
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
    [sendMessage, handsFreeGate]
  );

  const { setupAudio, startInput, shutdownAudio, audioProcessor } =
    useAudioProcessor(onOpusRecorded, { mobileOptimized: isLikelyMobile });

  const appendDelta = useCallback((role: "user" | "assistant", delta: string) => {
    if (!delta || !activeCallBot) return;
    const notice = role === "assistant" && voiceNoticeRef.current;

    setRawChatHistory((prev) => {
      let nextHistory: typeof prev;

      const shouldStartNew = forceNewMessageByRoleRef.current[role] || !liveVoiceMessageIdRef.current[role];
      if (shouldStartNew) {
        forceNewMessageByRoleRef.current[role] = false;
        liveVoiceMessageSeqRef.current += 1;
        liveVoiceMessageIdRef.current[role] = `voice-live-${role}-${Date.now()}-${liveVoiceMessageSeqRef.current}`;
        nextHistory = [...prev, { role, content: delta, notice }];
      } else {
        const last = prev[prev.length - 1];
        if (last && last.role === role && Boolean(last.notice) === notice) {
          const needsSpace =
            last.content.length > 0 &&
            !/\s$/.test(last.content) &&
            !/^[\s.,!?;:)\]}]/.test(delta);
          const next = [...prev];
          next[next.length - 1] = {
            ...last,
            content: last.content + (needsSpace ? " " : "") + delta,
          };
          nextHistory = next;
        } else {
          liveVoiceMessageSeqRef.current += 1;
          liveVoiceMessageIdRef.current[role] = `voice-live-${role}-${Date.now()}-${liveVoiceMessageSeqRef.current}`;
          nextHistory = [...prev, { role, content: delta, notice }];
        }
      }

      // PHONE-CALL MODEL: a voice call must NOT write into the chat timeline
      // store. Its live transcript stays in the engine (
      // fed by rawChatHistory above). The chat timeline is driven solely by the
      // normal SSE turn stream (turn_start / text_delta / turn_complete) — the
      // same path that renders a typed turn or a second-window view. Writing a
      // `voice-live-*` row here duplicated every user+assistant bubble on the
      // timeline (the voice-live id is non-`local-`, so deduplicateMessages
      // can't fold it against the canonical SSE/history row). Removed — the SSE
      // path (with canonical ids threaded from the call trigger) is the single
      // writer, so no duplicates and the timeline "just streams normally."

      return nextHistory;
    });
  }, [activeCallBot]);
  // Resolves true only when this press started a call (shouldConnect set).
  const onConnectButtonPress = async (): Promise<boolean> => {
    if (!selectedBot || !bawthubConfig.userId) {
      return false;
    }
    voiceNoticeRef.current = false;

    if (!shouldConnect) {
      if (callStartingRef.current) return false;
      callStartingRef.current = true;
      setIsStartingCall(true);
      try {
        if (!webSocketUrl) throw new Error("Voice connection is not ready yet. Try again");
        stopPlaybackForCall(); // before the mic opens (TASK-2937)
        const handsFree = await handsFreeForThisCall();
        // Hands-free never opens the web mic: on the phone that alone starts call mode.
        const hasMicrophoneAccess = handsFree || await askMicrophoneAccess();
        if (!callStartingRef.current) return false; // Page left while permission was pending.
        if (!hasMicrophoneAccess) {
          throw new Error("Microphone access failed. Check the microphone permission (browser or app settings) and selected input");
        }
        await setupAudio(handsFree);
        if (!callStartingRef.current) {
          shutdownAudio(); // The host left first, so nothing else closes this mic.
          return false;
        }
        useVoiceCallControls.getState().setHandsFree(handsFree);
        outputAnalyserRef.current = audioProcessor.current?.outputAnalyser ?? null;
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
        }
        useVoiceCallControls.setState({ resume: null, callError: null });
        setShouldConnect(true);
        return true;
      } catch (error) {
        if (!callStartingRef.current) return false;
        callRequestedRef.current = false;
        shutdownAudio();
        outputAnalyserRef.current = null;
        console.warn("[voice] Call startup failed", error);
        // One toast for repeated failed starts (e.g. tapping Call while the mic is refused).
        notify.error(voiceStartupMessage(error), { durationMs: 30_000, source: "voice", dedupeKey: "voice-startup" });
        return false;
      } finally {
        // Held through setupAudio() so the call's audio route never drops
        // between the permission probe and the recorder (TASK-2997).
        releaseMicrophoneProbe();
        callStartingRef.current = false;
        setIsStartingCall(false);
      }
    } else {
      callRequestedRef.current = false;
      setShouldConnect(false);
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
      liveVoiceMessageIdRef.current = { user: null, assistant: null };
      useVoiceCallControls.getState().clearLiveUserText();
      if (canonicalSyncTimerRef.current) clearTimeout(canonicalSyncTimerRef.current);
      if (activeCallBot) void syncCanonicalTimeline(activeCallBot, bawthubConfig.userId);
    }
    return false;
  };


  useEffect(() => { onConnectButtonPressRef.current = onConnectButtonPress; });

  // Sync isInCall with shouldConnect, and PIN the call bot. When a call starts
  // we capture whoever is selected right now; the pin holds until hangup so
  // navigating chats mid-call never switches the call. selectedBot is read via
  // ref so a mid-call navigation doesn't re-capture.
  useEffect(() => {
    setIsInCall(shouldConnect);
    setResponseAudioCallActive(shouldConnect);
    if (!shouldConnect) {
      useVoiceCallControls.getState().clearBotSpeech();
      useVoiceCallControls.getState().setDroppedUtterance(null);
      useVoiceCallControls.getState().setHandsFree(false);
    }
    setCallBot(shouldConnect ? selectedBotRef.current : null);
  }, [shouldConnect, setIsInCall, setCallBot]);

  // Keep aiSpeakingRef in context up to date for AvatarViewer
  useEffect(() => {
    aiSpeakingRef.current = speakingState.ai;
  }, [speakingState.ai, aiSpeakingRef]);

  // Cleanup audio processor on unmount (TTS cleanup is in VoiceCallContext)
  useEffect(() => {
    return () => {
      callStartingRef.current = false;
      callRequestedRef.current = false;
      shutdownAudio();
      outputAnalyserRef.current = null;
      aiSpeakingRef.current = false;
    };
  }, [shutdownAudio, outputAnalyserRef, aiSpeakingRef]);

  // Real close events are handled by onClose above. A cached CLOSED state
  // from a previous call must not tear down a newly requested connection.

  // Handle incoming messages
  useEffect(() => {
    if (lastMessage === null) return;

    const data = JSON.parse(lastMessage.data);
    if (data.type === "response.audio.delta") {
      // On mobile, suppress mic for 2.5s when first audio arrives so echo
      // cancellation can calibrate before we send mic data.
      if (isLikelyMobile && !firstAudioReceivedRef.current) {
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
      const lastSentTypes = lastSent.map((m) => {
        try { return JSON.parse(m).type; } catch { return "binary"; }
      });
      const context = lastSentTypes.length > 0
        ? `\nLast sent: [${lastSentTypes.join(", ")}]`
        : "";
      console.warn("[WS error]", err, "| last sent:", lastSent.slice(-2));
      // Preserve the old 30s auto-dismiss (ErrorMessages ERROR_TIMEOUT_SEC);
      // manual close is built into the notification host.
      const notifyFn = isWarning ? notify.warning : notify.error;
      notifyFn(parts + detailStr + context, { durationMs: 30_000, source: "voice" });
    } else if (data.type === "response.created") {
      // The caller's turn is captured; the server sends no transcription
      // .completed, so the live line clears here.
      useVoiceCallControls.getState().clearLiveUserText();
      // TASK-2863: a new reply replaces the spoken line.
      audioProcessor.current?.replyStarted?.();
      useVoiceCallControls.getState().clearBotSpeech();
      voiceNoticeRef.current = false;
    } else if (data.type === "bawthub.interrupted_by_vad") {
      // Talked over: the voice stops at once, the light on the last word heard.
      audioProcessor.current?.cutReply?.();
    } else if (data.type === "bawthub.voice_notice") {
      // Only a definite pre-admission refusal returns typed text; a queued
      // or uncertain turn may still answer, so its text is not retryable.
      if (data.refused === true) restoreTypedTextOnRefusal();
      else settleTypedTextAdmitted();
      voiceNoticeRef.current = true;
      notify.warning(String(data.text), { source: "voice" });
    } else if (data.type === "bawthub.attachments_sent" || data.type === "bawthub.attachments_claimed") {
      emitCallAttachmentEvent(data as CallAttachmentEvent);
    } else if (data.type === "bawthub.conversation_state") {
      // TASK-300 — authoritative pipeline phase drives the status pill
      // directly. No intermediate mapping; conversationPhase is rendered
      // as-is (listening / captured / waiting_llm / streaming_text /
      // speaking_tts).
      queueMicrotask(() => setConversationPhase(data.state as ConversationPhase));
      // TASK-2785: leaving review ends it, whichever way it ended.
      if (data.state !== "review") useVoiceCallControls.getState().setPendingSubmit(null);
      // TASK-3031: a "Not sent" row stays until the next utterance goes on.
      if (data.state === "review" || data.state === "waiting_llm") useVoiceCallControls.getState().setDroppedUtterance(null);
    } else if (data.type === "bawthub.pending_submit") {
      const seconds = Number(data.seconds) || 0;
      // TASK-2990: after Edit the composer owns the caller's words, so the
      // utterance joins its draft and the server's copy is dropped.
      if (activeCallBot && callComposerFinal(activeCallBot, String(data.text ?? ""))) {
        sendMessage(JSON.stringify({ type: "bawthub.cancel_pending" }));
        dropLiveUserLine();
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
      dropLiveUserLine();
    } else if (data.type === "bawthub.transcription_partial") {
      // TASK-3527: CPU STT's live guess; display only, replaced as it changes.
      if (typeof data.text === "string") useVoiceCallControls.getState().setLiveUserPartial(data.text);
    } else if (data.type === "conversation.item.input_audio_transcription.delta") {
      appendDelta("user", data.delta);
      // TASK-2428: the chat call shows the caller's words as they're heard.
      if (typeof data.delta === "string") useVoiceCallControls.getState().appendLiveUserText(data.delta);
    } else if (data.type === "response.text.delta") {
      settleTypedTextAdmitted();
      appendDelta("assistant", data.delta);
      if (typeof data.delta === "string") {
        // TASK-3870: shown when its audio is heard, not when it arrives.
        const words = audioProcessor.current?.words;
        if (words) words.add(data.delta, data.at);
        else useVoiceCallControls.getState().appendBotSpeech(data.delta);
      }
      // TASK-299: the status pill is now driven by the explicit
      // `bawthub.conversation_state` phase (streaming_text), not inferred here.
    } else if (data.type === "conversation.item.input_audio_transcription.completed") {
      forceNewMessageByRoleRef.current.user = true;
      liveVoiceMessageIdRef.current.user = null;
      // The interim line settles into the caller's message from history.
      useVoiceCallControls.getState().clearLiveUserText();
      scheduleCanonicalTimelineSync(120);
    } else if (data.type === "response.audio.done" || data.type === "response.done") {
      audioProcessor.current?.words?.end();
      // response.text.done arrives before the synthesizer finishes emitting
      // response.text.delta chunks; closing here splits one spoken reply.
      forceNewMessageByRoleRef.current.assistant = true;
      liveVoiceMessageIdRef.current.assistant = null;
      scheduleCanonicalTimelineSync(120);
    }
  }, [appendDelta, audioProcessor, isLikelyMobile, lastMessage, scheduleCanonicalTimelineSync, activeCallBot, dropLiveUserLine, sendMessage]);

  // Send initial config on connect — only when readyState transitions to OPEN
  // Shared with text/streaming voice; the existing catalog-change effect below
  // still re-pushes updates to an already-connected legacy voice session.
  const { visible: avatarVisible, animations: animationCatalog } = useAvatarAnimations(isAvatarVisible);

  const prevReadyStateRef = useRef(readyState);
  // useEffectEvent captures the latest values of the closure variables without
  // adding them to the effect's dependency array — so the effect can re-fire
  // only on readyState transitions while still reading fresh config.
  const sendInitialSessionConfig = useEffectEvent(() => {
    forceNewMessageByRoleRef.current = { user: true, assistant: true };
    liveVoiceMessageIdRef.current = { user: null, assistant: null };
    sendMessage(
      JSON.stringify({
        type: "session.update",
        session: {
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
          speech_rate: speechRate,
          tts_mode: true,
          // TASK-214: hand the animation catalog + visibility signal to the
          // backend at connect time. animations get re-sent if the catalog
          // changes during the session (see effect below).
          animations: animationCatalog,
          avatar_visible: avatarVisible,
        },
      })
    );
    sessionConfiguredRef.current = true;
    // OpusHead/OpusTags can arrive before the socket opens. Send them only
    // after session.update, then release the queued audio in original order.
    try {
      startInput();
      useVoiceCallControls.setState({ callSession: randomUuid() });
    } catch (error) {
      callRequestedRef.current = false;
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
    sendMessage(
      JSON.stringify({
        type: "session.update",
        session: {
          allow_recording: false,
          avatar_visible: avatarVisible,
        },
      })
    );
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
    sendMessage(
      JSON.stringify({
        type: "session.update",
        session: {
          allow_recording: false,
          animations: animationCatalog,
        },
      })
    );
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
    sendMessage(
      JSON.stringify({
        type: "session.update",
        session: {
          allow_recording: false,
          paused: isPaused,
        },
      })
    );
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
    sendMessage(JSON.stringify({
      type: "session.update",
      session: { allow_recording: false, review_seconds: reviewSeconds },
    }));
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
    sendMessage(JSON.stringify({
      type: "session.update",
      session: { allow_recording: false, send_keyword: sendKeyword },
    }));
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
    sendMessage(JSON.stringify({
      type: "session.update",
      session: { allow_recording: false, quiet_check_seconds: quietCheckSeconds },
    }));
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
    sendMessage(JSON.stringify({
      type: "session.update",
      session: { allow_recording: false, voice_filter: voiceFilter },
    }));
  });
  useEffect(() => {
    pushVoiceFilter();
  }, [voiceFilter]);

  // TASK-2788: reply speed, saved per browser; takes effect on the next reply.
  const prevRateRef = useRef(speechRate);
  const pushSpeechRate = useEffectEvent(() => {
    if (prevRateRef.current === speechRate) return;
    prevRateRef.current = speechRate;
    if (readyState !== ReadyState.OPEN) return;
    sendMessage(JSON.stringify({
      type: "session.update",
      session: { allow_recording: false, speech_rate: speechRate },
    }));
  });
  useEffect(() => {
    pushSpeechRate();
  }, [speechRate]);

  // The caller went private during the call: everything from here on belongs to
  // that conversation, which is never saved.
  const pushCallThread = useEffectEvent(() => {
    if (readyState !== ReadyState.OPEN) return;
    sendMessage(JSON.stringify({
      type: "session.update",
      session: { allow_recording: false, session_id: callThread },
    }));
  });
  const prevCallThreadRef = useRef(callThread);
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
  const prevVoiceRef = useRef(bawthubConfig.voice);
  const prevBotRef = useRef(activeCallBot);
  const liveUpdateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
      sendMessage(
        JSON.stringify({
          type: "session.update",
          session: {
            bot_id: activeCallBot,
            voice: bawthubConfig.voice,
            voice_name: bawthubConfig.voiceName,
            allow_recording: false,
            tts_mode: true,
          },
        })
      );
      // Re-enable audio after backend has had time to process
      setTimeout(() => { sessionConfiguredRef.current = true; }, 500);
    }, 50);
  });
  useEffect(() => {
    pushLiveBotVoiceUpdate();
  }, [bawthubConfig.voice, bawthubConfig.voiceName, activeCallBot, readyState]);

  // TASK-300 Send now: end-of-turn + submit, bypassing VAD pause detection.
  // Returns false when the client-side double-tap gate drops the press.
  const sendNow = useCallback(() => {
    if (conversationPhase !== "listening" && conversationPhase !== "review") return false;
    useVoiceCallControls.getState().setPendingSubmit(null);
    sendMessage(JSON.stringify({ type: "bawthub.force_response" }));
    // Optimistic: show "Heard you…" immediately; the server's
    // bawthub.conversation_state event confirms/corrects shortly after.
    setConversationPhase("captured");
    return true;
  }, [conversationPhase, sendMessage]);

  // TASK-2785: discard the utterance waiting in review. The server ignores
  // a cancel that arrives after it already sent, and its phase event wins.
  const cancelPending = useCallback(() => {
    if (conversationPhase !== "review" || readyState !== ReadyState.OPEN) return false;
    sendMessage(JSON.stringify({ type: "bawthub.cancel_pending" }));
    useVoiceCallControls.getState().setPendingSubmit(null);
    dropLiveUserLine();
    setConversationPhase("listening");
    return true;
  }, [conversationPhase, readyState, sendMessage, dropLiveUserLine]);

  // TASK-3883: drop what was heard so far, while speaking or settling. The
  // server also drops late words for speech from before the press.
  const startOver = useCallback(() => {
    if ((conversationPhase !== "listening" && conversationPhase !== "captured") || readyState !== ReadyState.OPEN) return false;
    sendMessage(JSON.stringify({ type: "bawthub.start_over" }));
    dropLiveUserLine();
    setConversationPhase("listening");
    return true;
  }, [conversationPhase, readyState, sendMessage, dropLiveUserLine]);

  // TASK-2785: Stop talking. The server ends the reply; flushing the output
  // worklet silences audio that has already arrived.
  const stopTalking = useCallback(() => {
    if (readyState !== ReadyState.OPEN) return false;
    if (conversationPhase !== "speaking_tts" && conversationPhase !== "streaming_text") return false;
    sendMessage(JSON.stringify({ type: "bawthub.interrupt" }));
    audioProcessor.current?.outputWorklet.port.postMessage({ type: "reset" });
    audioProcessor.current?.words?.clear();
    interruptAvatarSpeech();
    return true;
  }, [conversationPhase, readyState, sendMessage, audioProcessor]);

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
  const sendText = useCallback((text: string, { attachments = true }: { attachments?: boolean } = {}) => {
    const prompt = text.trim();
    if (!prompt || !shouldConnect || readyState !== ReadyState.OPEN) return false;
    sendMessage(JSON.stringify({ type: "bawthub.text_prompt", text: prompt, attachments }));
    setConversationPhase("waiting_llm");
    return true;
  }, [shouldConnect, readyState, sendMessage]);

  // TASK-3867: an attachment in the message box, for the caller's next words.
  const sendAttachment = useCallback((report: CallAttachmentReport) => {
    if (!sessionConfiguredRef.current || readyState !== ReadyState.OPEN) return false;
    sendMessage(JSON.stringify({ type: "bawthub.attachment", ...report }));
    return true;
  }, [readyState, sendMessage]);

  return {
    rawChatHistory,
    speakingState,
    isLikelyMobile,
    useLiteRendering,
    callDuration,
    microphoneAccess,
    shouldConnect,
    isStartingCall,
    isPaused,
    setIsPaused,
    isMuted,
    setIsMuted,
    conversationPhase,
    isSocketOpen: readyState === ReadyState.OPEN,
    transportReady: webSocketUrl !== null,
    healthStatus,
    audioProcessor,
    onConnectButtonPress,
    sendNow,
    sendText,
    sendAttachment,
    cancelPending,
    startOver,
    stopTalking,
    micLevel,
  };
}
