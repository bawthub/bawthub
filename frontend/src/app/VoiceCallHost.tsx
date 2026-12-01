"use client";
import { useEffect, useRef } from "react";
import { realtimeVoiceArgs } from "./BawtHubConfigurator";
import { useVoiceCallEngine } from "./useVoiceCallEngine";
import { consumeStartRequest, useVoiceCallControls } from "./voiceCallControls";
import { useBackendServerUrl } from "./useBackendServerUrl";
import { useBots } from "@/lib/useBots";
import { useVoiceCall } from "./VoiceCallContext";
import { useAppStore } from "./useAppStore";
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
  const selectedBot = requestedBot ?? primaryBot;
  const selectedUser = useAppStore((s) => s.selectedUser);
  // The call stays pinned to the bot it started with; navigating chats
  // changes selectedBot, not the call.
  const activeCallBot = callBot ?? selectedBot;
  const { bots, isLoading: botsLoading } = useBots();
  const callBotRecord = bots.find((b) => b.slug === activeCallBot);
  // One voice per bot: the call speaks with the voice chat uses for this bot.
  const callVoice = useChatVoiceControls(activeCallBot, botVoice(callBotRecord).voice, botsLoading || !callBotRecord);
  const backendServerUrl = useBackendServerUrl();
  const voiceArgs = realtimeVoiceArgs(callVoice.effectiveVoiceId, callVoice.voices);

  const engine = useVoiceCallEngine({
    activeCallBot,
    selectedBot,
    userId: selectedUser,
    ...voiceArgs,
    backendServerUrl,
    minimized: true,
  });
  const {
    callDuration, shouldConnect, isStartingCall, isPaused, setIsPaused, isMuted, setIsMuted,
    conversationPhase, transportReady, onConnectButtonPress: toggleCall, sendNow, sendText,
  } = engine;

  const setCallControls = useVoiceCallControls((st) => st.setControls);
  const startRequested = useVoiceCallControls((st) => st.startRequested);
  const toggleCallRef = useRef(toggleCall);
  const sendNowRef = useRef(sendNow);
  const sendTextRef = useRef(sendText);
  useEffect(() => {
    toggleCallRef.current = toggleCall;
    sendNowRef.current = sendNow;
    sendTextRef.current = sendText;
  });
  const callBotLabel = callBotRecord?.name || activeCallBot || "Voice";
  useEffect(() => {
    setCallControls({
      inCall: shouldConnect,
      isStarting: isStartingCall,
      botLabel: callBotLabel,
      callDuration,
      isMuted,
      isPaused,
      conversationPhase,
      toggleCall: () => { void toggleCallRef.current(); },
      setMuted: setIsMuted,
      setPaused: setIsPaused,
      sendNow: () => sendNowRef.current(),
      callBot: shouldConnect ? activeCallBot : null,
      sendText: (text: string) => sendTextRef.current(text),
    });
  }, [setCallControls, activeCallBot, shouldConnect, isStartingCall, callBotLabel, callDuration, isMuted, isPaused, conversationPhase, setIsMuted, setIsPaused]);
  useEffect(() => () => setCallControls(null), [setCallControls]);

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
    consumeStartRequest({ ready: startReady, inCall: shouldConnect, start: () => toggleCallRef.current() }, requestLaunchedRef);
  }, [startRequested, startReady, shouldConnect]);

  return null;
}
