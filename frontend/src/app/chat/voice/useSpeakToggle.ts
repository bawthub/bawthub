"use client";

import { useCallback } from "react";
import { useVoiceCall } from "../../VoiceCallContext";
import { useChatVoicePrefs } from "./useChatVoicePrefs";
import { useVoicePlaybackStore } from "./voicePlaybackStore";

/**
 * One tap flips this bot's on/off, whoever holds the speaker. Turning off
 * releases the speaker only if this bot holds it; turning on claims it.
 */
export function speakToggleResult(enabled: boolean, isHolder: boolean): {
  enabled: boolean;
  speaker: "claim" | "release" | "keep";
} {
  if (enabled) return { enabled: false, speaker: isHolder ? "release" : "keep" };
  return { enabled: true, speaker: "claim" };
}

/**
 * "Speak responses" on/off for one bot, shared by the menu's Voice row and the
 * voice popup (TASK-2428). On means this bot's voice is enabled AND it holds
 * the singleton speaker (TASK-527) once turned on. Handing the speaker to an
 * already-on bot is claim() (picking a voice), not the switch.
 */
export function useSpeakToggle(selectedBot: string) {
  const { enabled, setEnabled } = useChatVoicePrefs(selectedBot);
  const prime = useVoicePlaybackStore((s) => s.stream[selectedBot]?.prime);
  const { currentSpeakerId, setCurrentSpeakerId } = useVoiceCall();
  const isHolder = currentSpeakerId === selectedBot;

  const toggle = useCallback(() => {
    const next = speakToggleResult(enabled, isHolder);
    setEnabled(next.enabled);
    if (next.speaker === "release") setCurrentSpeakerId(null);
    if (next.speaker === "claim") {
      setCurrentSpeakerId(selectedBot);
      prime?.(); // the click is the user gesture that unlocks the AudioContext
    }
  }, [enabled, isHolder, selectedBot, setEnabled, setCurrentSpeakerId, prime]);

  /** Claim the speaker and make sure voice is on (picking a voice does this). */
  const claim = useCallback(() => {
    if (!enabled) setEnabled(true);
    setCurrentSpeakerId(selectedBot);
    prime?.();
  }, [enabled, selectedBot, setEnabled, setCurrentSpeakerId, prime]);

  return { enabled, toggle, claim };
}
