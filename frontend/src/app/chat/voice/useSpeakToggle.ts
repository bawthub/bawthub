"use client";

import { useCallback } from "react";
import { useChatVoicePrefs } from "./useChatVoicePrefs";
import { useVoicePlaybackStore } from "./voicePlaybackStore";

/**
 * One tap flips this bot's voice on or off. TASK-3492: there is no speaker to
 * claim; every bot with voice on is heard, one reply after another. Turning
 * a bot off drops its queued and playing replies (its socket closes).
 */
export function speakToggleResult(enabled: boolean): { enabled: boolean; prime: boolean } {
  return enabled ? { enabled: false, prime: false } : { enabled: true, prime: true };
}

/** "Speak responses" on/off for one bot, shared by the menu's Voice row and the voice popup (TASK-2428). */
export function useSpeakToggle(selectedBot: string) {
  const { enabled, setEnabled } = useChatVoicePrefs(selectedBot);
  const prime = useVoicePlaybackStore((s) => s.stream[selectedBot]?.prime);

  const toggle = useCallback(() => {
    const next = speakToggleResult(enabled);
    setEnabled(next.enabled);
    if (next.prime) prime?.(); // the click is the user gesture that unlocks the AudioContext
  }, [enabled, setEnabled, prime]);

  /** Make sure voice is on (picking a voice does this). */
  const claim = useCallback(() => {
    if (!enabled) setEnabled(true);
    prime?.();
  }, [enabled, setEnabled, prime]);

  return { enabled, toggle, claim };
}
