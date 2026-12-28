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
import { notify } from "@/lib/notifications/notify";
import { isSoundBlocked, onSoundBlockedChange } from "../../useRealtimeAudioOutput";
import { botVoice } from "./botVoice";
import { useSpeakerMuted } from "@/lib/speakerMute";
import { useChatVoicePrefs } from "./useChatVoicePrefs";
import { useVoicePlaybackStore } from "./voicePlaybackStore";
import { useResponseAudio } from "../responseAudio/responseAudioStore";

/** An incidental tap plays a held reply only this soon after it was held. */
const FRESH_HELD_REPLY_MS = 60_000;

export default function ChatVoiceEngine({ selectedBot }: { selectedBot: string }) {
  const { bot, isLoading: botLoading } = useBotBySlug(selectedBot);
  const { voice: baseVoice } = botVoice(bot);
  const { enabled, volume } = useChatVoicePrefs(selectedBot);
  const muted = useSpeakerMuted(selectedBot);
  const { isInCall, callBot, audioOutput } = useVoiceCall();
  const { effectiveVoiceId, speed } = useChatVoiceControls(selectedBot, baseVoice, botLoading);

  // Server-owned per-turn TTS (TASK-457/458); its turns play through the
  // shared output queue, one bot's reply after another (TASK-3492).
  const { status, error, turnActive, speaking, stop, prime, getAnalyser, getSpokenText } = useStreamingVoice({
    // A call to this bot speaks its delivery-started replies even with chat
    // voice off (TASK-2964). A bot muted on this client never streams here
    // (TASK-3490); the speaker lock is untouched.
    enabled: (enabled || (isInCall && callBot === selectedBot)) && !muted && !!effectiveVoiceId,
    voiceId: effectiveVoiceId,
    speed,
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
  // TASK-3490: the composer shows Stop audio (not the mute toggle) whenever
  // this bot's reply is audible: the socket's turn latch drops at `done` or a
  // stall while the shared output queue is still playing it. Stop and mute
  // both drop this bot's turns from the queue, so nothing resumes afterwards.
  const { outputArbiter } = useVoiceCall();
  const arbiter = outputArbiter.arbiter;
  const queuePlaying = outputArbiter.state.speaking?.botId === selectedBot;
  const stopReply = useCallback(() => {
    stop();
    arbiter.mute(selectedBot, "skipped");
  }, [stop, arbiter, selectedBot]);
  useEffect(() => {
    if (muted) arbiter.mute(selectedBot);
  }, [muted, arbiter, selectedBot]);
  const player = useMemo(
    () => ({ active: turnActive || queuePlaying, stop: stopReply, prime, status, error, speaking, getAnalyser, getSpokenText: readSpokenText }),
    [turnActive, queuePlaying, stopReply, prime, status, error, speaking, getAnalyser, readSpokenText],
  );
  const setStream = useVoicePlaybackStore((s) => s.setStream);
  useEffect(() => {
    setStream(selectedBot, player);
  }, [setStream, selectedBot, player]);
  useEffect(() => () => setStream(selectedBot, null), [setStream, selectedBot]);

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
