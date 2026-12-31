"use client";
import { keepUnsentCallWords } from "./callUnsentWords";
import { startCallComposer } from "./callComposer";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { engineVoiceArg, getVoiceDisplayName, realtimeVoiceArgs } from "./BawtHubConfigurator";
import { saveCallSpeaker } from "./saveCallSpeaker";
import { useVoiceCallEngine } from "./useVoiceCallEngine";
import type { Speaker } from "@/lib/wire/voice";
import { consumeStartRequest, SPEED_PROVIDERS, useVoiceCallControls } from "./voiceCallControls";
import { useBackendServerUrl } from "./useBackendServerUrl";
import { useBots } from "@/lib/useBots";
import { useVoiceCall } from "./VoiceCallContext";
import { useAppStore } from "@/lib/useAppStore";
import { currentBotId } from "./(app)/(fullscreen)/_botShell/botRouteState";
import { botVoice } from "./chat/voice/botVoice";
import { useChatVoiceControls } from "./chat/useChatVoiceControls";

/**
 * TASK-2428: the app shell's call engine host. It renders nothing; the chat
 * composer's call button and the docked call bar are the call's UI. It is
 * mounted only while a call is requested or active, and publishes the call's
 * state and actions through `useVoiceCallControls`.
 */
export default function VoiceCallHost() {
  const { callBot } = useVoiceCall();
  // The pane that started the call wins over the primary pane (split screen).
  const requestedBot = useVoiceCallControls((st) => st.requestedBot);
  const primaryBot = useAppStore((s) => s.selectedBot);
  const { bots, isLoading: botsLoading } = useBots();
  // The phone's assistant button may still name a renamed bot by its old ID.
  const selectedBot = currentBotId(requestedBot ?? primaryBot, bots);
  const selectedUser = useAppStore((s) => s.selectedUser);
  // The call stays pinned to the bot it started with; navigating chats
  // changes selectedBot, not the call.
  const activeCallBot = callBot ?? selectedBot;
  const callBotRecord = bots.find((b) => b.slug === activeCallBot);
  // One voice per bot: the call speaks with the voice chat uses for this bot.
  const callVoice = useChatVoiceControls(activeCallBot, botVoice(callBotRecord).voice, botsLoading || !callBotRecord);
  const backendServerUrl = useBackendServerUrl();
  const voiceArgs = realtimeVoiceArgs(callVoice.effectiveVoiceId, callVoice.voices);

  // TASK-4241: the voice of the bot the call is asked to go on with.
  const nextBot = useVoiceCallControls((st) => st.callSwitch?.bot ?? null);
  const nextRecord = nextBot ? bots.find((b) => b.slug === nextBot) : undefined;
  const nextVoice = useChatVoiceControls(nextBot ?? activeCallBot, botVoice(nextRecord).voice, !nextRecord);
  const nextCallBot = nextRecord && !nextVoice.voiceLoading
    ? { bot: nextRecord.slug, ...realtimeVoiceArgs(nextVoice.effectiveVoiceId, nextVoice.voices), speed: nextVoice.speed }
    : null;

  const engine = useVoiceCallEngine({
    activeCallBot,
    selectedBot,
    userId: selectedUser,
    ...voiceArgs,
    speed: callVoice.speed,
    backendServerUrl,
    nextCallBot,
  });
  const {
    callDuration, shouldConnect, isStartingCall, reconnecting, isPaused, setIsPaused, isMuted, setIsMuted,
    conversationPhase, transportReady, startCall, hangUp, silence, sendNow, sendText, sendAttachment,
    cancelPending, startOver, stopTalking, switchBot, micLevel, setSpeaker: speakAs,
  } = engine;
  const queryClient = useQueryClient();
  const setSpeaker = useCallback(async (speaker: Speaker) => {
    await speakAs(speaker);
    return saveCallSpeaker(queryClient, activeCallBot, speaker);
  }, [speakAs, queryClient, activeCallBot]);
  // TASK-2785: the bar's voice picker; changing it re-voices the live call.
  const voiceChoices = useMemo(
    () => callVoice.voices.map((v) => ({
      id: v.id,
      name: `${getVoiceDisplayName(v)} · ${v.provider}`,
      // TASK-2788: only some engines apply a speech rate; others ignore it.
      speed: SPEED_PROVIDERS.has(v.provider),
      provider: v.provider,
      locale: typeof v.extras?.locale === "string" ? v.extras.locale : undefined,
      ...(v.provider === "moshi" && { moshiPath: engineVoiceArg(v) }),
    })),
    [callVoice.voices],
  );
  const setVoiceRef = useRef(callVoice.setVoice);
  const setSpeedRef = useRef(callVoice.setSpeed);

  const setCallControls = useVoiceCallControls((st) => st.setControls);
  const startRequested = useVoiceCallControls((st) => st.startRequested);
  const startCallRef = useRef(startCall);
  const hangUpRef = useRef(hangUp);
  const sendNowRef = useRef(sendNow);
  const sendTextRef = useRef(sendText);
  const sendAttachmentRef = useRef(sendAttachment);
  const callSession = useVoiceCallControls((st) => st.callSession);
  const cancelPendingRef = useRef(cancelPending);
  const startOverRef = useRef(startOver);
  const stopTalkingRef = useRef(stopTalking);
  const switchBotRef = useRef(switchBot);
  const micLevelRef = useRef(micLevel);
  useEffect(() => {
    startCallRef.current = startCall;
    hangUpRef.current = hangUp;
    sendNowRef.current = sendNow;
    sendTextRef.current = sendText;
    sendAttachmentRef.current = sendAttachment;
    cancelPendingRef.current = cancelPending;
    startOverRef.current = startOver;
    stopTalkingRef.current = stopTalking;
    switchBotRef.current = switchBot;
    micLevelRef.current = micLevel;
    setVoiceRef.current = callVoice.setVoice;
    setSpeedRef.current = callVoice.setSpeed;
  });
  const callBotLabel = callBotRecord?.name || activeCallBot || "Voice";
  useEffect(() => {
    setCallControls({
      inCall: shouldConnect,
      isStarting: isStartingCall,
      reconnecting,
      botLabel: callBotLabel,
      callDuration,
      isMuted,
      isPaused,
      conversationPhase,
      hangUp: () => hangUpRef.current(),
      silence,
      setMuted: setIsMuted,
      setPaused: setIsPaused,
      sendNow: () => sendNowRef.current(),
      callBot: shouldConnect ? activeCallBot : null,
      sendText: (text, options) => sendTextRef.current(text, options),
      sendAttachment: (report) => sendAttachmentRef.current(report),
      callSession,
      cancelPending: () => cancelPendingRef.current(),
      startOver: () => startOverRef.current(),
      stopTalking: () => stopTalkingRef.current(),
      switchBot: (bot) => switchBotRef.current(bot),
      micLevel: () => micLevelRef.current(),
      voices: voiceChoices,
      voiceId: callVoice.effectiveVoiceId,
      setVoice: (voiceId) => setVoiceRef.current(voiceId),
      speed: callVoice.speed,
      setSpeed: (speed) => setSpeedRef.current(speed),
      setSpeaker,
    });
  }, [setCallControls, setSpeaker, silence, callSession, activeCallBot, shouldConnect, isStartingCall, reconnecting, callBotLabel, callDuration, isMuted, isPaused, conversationPhase, setIsMuted, setIsPaused, voiceChoices, callVoice.effectiveVoiceId, callVoice.speed]);
  useEffect(() => () => setCallControls(null), [setCallControls]);
  // TASK-2990: the caller's words go into the call bot's composer.
  useEffect(() => startCallComposer(), []);
  useEffect(() => keepUnsentCallWords(), []);

  // A composer-requested call starts once user, bot and transport are ready.
  // The request keeps this host mounted until the shell's isInCall commits
  // (the shell clears it then); a failed start clears it here.
  const requestLaunchedRef = useRef(false);
  const startReady = Boolean(selectedBot && selectedUser && transportReady && !callVoice.voiceLoading);
  useEffect(() => {
    if (!startRequested) {
      requestLaunchedRef.current = false;
      return;
    }
    consumeStartRequest({ ready: startReady, inCall: shouldConnect, start: () => startCallRef.current() }, requestLaunchedRef);
  }, [startRequested, startReady, shouldConnect]);

  return null;
}
