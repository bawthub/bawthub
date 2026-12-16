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

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useBotBySlug } from "@/lib/useBots";
import { useStreamingVoice } from "../useStreamingVoice";
import { useChatVoiceControls } from "../useChatVoiceControls";
import { useVoiceCall } from "../../VoiceCallContext";
import { useChatStore } from "../useChatStore";
import { notify } from "../../notifications";
import { isSoundBlocked, onSoundBlockedChange } from "../../useRealtimeAudioOutput";
import { botVoice } from "./botVoice";
import { useChatVoicePrefs } from "./useChatVoicePrefs";
import { useVoicePlaybackStore } from "./voicePlaybackStore";
import { useResponseAudio } from "../responseAudio/responseAudioStore";

/** An incidental tap plays a held reply only this soon after it was held. */
const FRESH_HELD_REPLY_MS = 60_000;

export default function ChatVoiceEngine({ selectedBot }: { selectedBot: string }) {
  const { bot, isLoading: botLoading } = useBotBySlug(selectedBot);
  const { voice: baseVoice } = botVoice(bot);
  const { enabled, volume } = useChatVoicePrefs(selectedBot);
  const { currentSpeakerId, setCurrentSpeakerId, isInCall, callBot, voiceConsumerBots, audioOutput } = useVoiceCall();
  const { effectiveVoiceId } = useChatVoiceControls(selectedBot, baseVoice, botLoading);

  // Server-owned per-turn TTS (TASK-457/458); the hook gates audio on the
  // speaker lock (plays only while currentSpeakerId === selectedBot).
  const { status, error, turnActive, speaking, stop, prime, getAnalyser, getSpokenText } = useStreamingVoice({
    // A call to this bot speaks its delivery-started replies even with chat
    // voice off (TASK-2964).
    enabled: (enabled || (isInCall && callBot === selectedBot)) && !!effectiveVoiceId,
    voiceId: effectiveVoiceId,
    botId: selectedBot,
    volume,
  });

  // `speaking` is derived from estimated worklet drain time and can briefly
  // resurrect on a late frame; Stop follows the one-way per-turn latch.
  // getSpokenText is rebuilt each render; publish a stable reader of the latest.
  const spokenTextRef = useRef(getSpokenText);
  useEffect(() => {
    spokenTextRef.current = getSpokenText;
  });
  const readSpokenText = useCallback(() => spokenTextRef.current(), []);
  const player = useMemo(
    () => ({ active: turnActive, stop, prime, status, error, speaking, getAnalyser, getSpokenText: readSpokenText }),
    [turnActive, stop, prime, status, error, speaking, getAnalyser, readSpokenText],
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

  // TASK-3020: the browser refused to start this reply's audio (nobody has
  // clicked or typed in the page since it loaded). The reply waits in the
  // output; Play hears it. An incidental tap or key also plays it while it is
  // fresh; later, the tap only unblocks sound and drops the stale reply (its
  // own player still has it), so an old reply never starts out of nowhere.
  const soundBlocked = useSyncExternalStore(onSoundBlockedChange, isSoundBlocked, () => false);
  const resumeOutput = audioOutput.resumeOutput;
  const botName = bot?.name ?? selectedBot;
  // Latch on the first blocked reply: the turn latch drops while the reply
  // waits (nothing drains from a suspended output), but the reply is still
  // held, so the prompt stays until it plays.
  const [replyHeld, setReplyHeld] = useState(false);
  if (soundBlocked && turnActive && !replyHeld) setReplyHeld(true);
  if (!soundBlocked && replyHeld) setReplyHeld(false);
  useEffect(() => {
    if (!replyHeld) return;
    const heldAt = performance.now();
    let settled = false;
    const settle = () => {
      settled = true;
      notify.dismiss(id);
    };
    const play = () => {
      settle();
      resumeOutput();
    };
    const drop = () => {
      settle();
      stop();
      resumeOutput();
    };
    const id = notify.info(`${botName}'s spoken reply is waiting`, {
      dedupeKey: "sound-blocked",
      source: "voice",
      durationMs: null,
      action: { label: "Play", onClick: play },
    });
    // After the target's own handlers run: a tap on the reply's saved-audio
    // player starts that recording instead, so drop the live copy rather
    // than speak it a second time afterwards.
    const onIncidental = () => setTimeout(() => {
      if (settled) return; // the prompt's own Play
      if (useResponseAudio.getState().playing) {
        settle();
        stop();
      } else if (performance.now() - heldAt < FRESH_HELD_REPLY_MS) play();
      else drop();
    }, 0);
    window.addEventListener("click", onIncidental, { once: true, capture: true });
    window.addEventListener("keydown", onIncidental, { once: true, capture: true });
    return () => {
      notify.dismiss(id);
      window.removeEventListener("click", onIncidental, { capture: true });
      window.removeEventListener("keydown", onIncidental, { capture: true });
    };
  }, [replyHeld, resumeOutput, stop, botName]);

  return null;
}
