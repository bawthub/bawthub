"use client";

/** The per-bot voice on/off and the shared output volume preferences. */
import { useCallback } from "react";
import { usePreference } from "@/lib/preferences";
import { useVoiceConfigured } from "../../VoiceCapability";
import { OUTPUT_VOLUME_PREF_KEY, STREAMING_VOICE_PREF_KEY } from "./voicePrefs";

export function useChatVoicePrefs(selectedBot: string) {
  const [byBot, setByBot] = usePreference<Record<string, boolean>>(STREAMING_VOICE_PREF_KEY, {});
  const configured = useVoiceConfigured();
  const enabled = configured && (byBot[selectedBot] ?? false);
  const setEnabled = useCallback(
    (v: boolean) => {
      const next = { ...byBot };
      if (v) next[selectedBot] = true;
      else delete next[selectedBot];
      setByBot(next);
    },
    [byBot, selectedBot, setByBot],
  );
  // User volume multiplier over the server makeup gain (1 = server default).
  const [volume, setVolume] = usePreference<number>(OUTPUT_VOLUME_PREF_KEY, 1);
  return { enabled, setEnabled, volume, setVolume };
}
