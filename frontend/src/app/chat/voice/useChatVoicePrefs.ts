"use client";

/** The per-bot voice on/off and the shared output volume preferences. */
import { useCallback } from "react";
import { usePreference, usePreferences } from "@/lib/preferences";
import { useVoiceConfigured } from "../../VoiceCapability";
import { OUTPUT_VOLUME_PREF_KEY, STREAMING_VOICE_PREF_KEY } from "./voicePrefs";

export function useChatVoicePrefs(selectedBot: string) {
  const [byBot] = usePreference<Record<string, boolean>>(STREAMING_VOICE_PREF_KEY, {});
  const { setEntry } = usePreferences();
  const configured = useVoiceConfigured();
  const enabled = configured && (byBot[selectedBot] ?? false);
  // TASK-3288: change only this bot's entry on the server. Writing the whole
  // map from this window's copy dropped bots another window had turned on.
  const setEnabled = useCallback(
    (v: boolean) => setEntry(STREAMING_VOICE_PREF_KEY, selectedBot, v ? true : null),
    [selectedBot, setEntry],
  );
  // User volume multiplier over the server makeup gain (1 = server default).
  const [volume, setVolume] = usePreference<number>(OUTPUT_VOLUME_PREF_KEY, 1);
  return { enabled, setEnabled, volume, setVolume };
}
