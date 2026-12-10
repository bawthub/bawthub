"use client";

/**
 * ChatVoiceEngine — the always-mounted streaming turn voice for one pane
 * (TASK-263; UI moved out in TASK-1702). Renders nothing. It owns the
 * long-lived turn-audio WebSocket via useStreamingVoice and publishes its
 * player to useVoicePlaybackStore, where the composer Stop button and the
 * `...` menu voice section find it.
 *
 * Keep it mounted while the touch composer is typing: unmounting closed the
 * subscription as soon as Android entered text, then remounted too late to
 * receive the turn the Send action had just started.
 */

import { useEffect, useMemo, useRef } from "react";
import { useBotBySlug } from "@/lib/useBots";
import { useStreamingVoice } from "../useStreamingVoice";
import { useChatVoiceControls } from "../useChatVoiceControls";
import { useVoiceCall } from "../../VoiceCallContext";
import { useChatStore } from "../useChatStore";
import { notify } from "../../notifications";
import { botVoice } from "./botVoice";
import { useChatVoicePrefs } from "./useChatVoicePrefs";
import { useVoicePlaybackStore } from "./voicePlaybackStore";

export default function ChatVoiceEngine({ selectedBot }: { selectedBot: string }) {
  const { bot, isLoading: botLoading } = useBotBySlug(selectedBot);
  const { voice: baseVoice } = botVoice(bot);
  const { enabled, volume } = useChatVoicePrefs(selectedBot);
  const { currentSpeakerId, setCurrentSpeakerId, isInCall, callBot, voiceConsumerBots } = useVoiceCall();
  const { effectiveVoiceId } = useChatVoiceControls(selectedBot, baseVoice, botLoading);

  // Server-owned per-turn TTS (TASK-457/458); the hook gates audio on the
  // speaker lock (plays only while currentSpeakerId === selectedBot).
  const { status, error, turnActive, stop, prime } = useStreamingVoice({
    // A call to this bot speaks its delivery-started replies even with chat
    // voice off (TASK-2964).
    enabled: (enabled || (isInCall && callBot === selectedBot)) && !!effectiveVoiceId,
    voiceId: effectiveVoiceId,
    botId: selectedBot,
    volume,
  });

  // `speaking` is derived from estimated worklet drain time and can briefly
  // resurrect on a late frame; Stop follows the one-way per-turn latch.
  const player = useMemo(
    () => ({ active: turnActive, stop, prime, status, error }),
    [turnActive, stop, prime, status, error],
  );
  const setStream = useVoicePlaybackStore((s) => s.setStream);
  useEffect(() => {
    setStream(selectedBot, player);
  }, [setStream, selectedBot, player]);
  useEffect(() => () => setStream(selectedBot, null), [setStream, selectedBot]);

  // TASK-528: dropped-audio feedback when another pane holds the speaker. Fire
  // on the null → id rising edge of THIS bot's active stream, only when voice
  // is on with a real voice, not in a call, and a different LIVE consumer
  // holds the lock (rules out a stale lock from a bot navigated away from).
  const activeStreamMessageId = useChatStore(
    (s) => s.bots[selectedBot]?.activeStreamMessageId ?? null,
  );
  const { bot: holderBot } = useBotBySlug(currentSpeakerId);
  const prevActiveStreamRef = useRef<string | null>(activeStreamMessageId);
  useEffect(() => {
    const prev = prevActiveStreamRef.current;
    prevActiveStreamRef.current = activeStreamMessageId;
    if (prev !== null || activeStreamMessageId === null) return;
    if (
      !enabled ||
      !effectiveVoiceId ||
      isInCall ||
      currentSpeakerId === null ||
      currentSpeakerId === selectedBot ||
      !voiceConsumerBots.includes(currentSpeakerId)
    )
      return;
    notify.info(`${holderBot?.name ?? "Another bot"} is speaking on the other pane`, {
      dedupeKey: "speaker-busy",
      source: "voice",
      action: {
        label: "Speak here",
        onClick: () => {
          setCurrentSpeakerId(selectedBot);
          prime();
        },
      },
    });
  }, [
    activeStreamMessageId, enabled, effectiveVoiceId, voiceConsumerBots, isInCall,
    currentSpeakerId, selectedBot, holderBot, setCurrentSpeakerId, prime,
  ]);

  return null;
}
