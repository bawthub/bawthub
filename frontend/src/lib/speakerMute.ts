"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEVICE_STORE_KEYS } from "@/lib/prefKeys";

/**
 * Per-bot speaker mute (TASK-3490), kept in THIS browser's localStorage only:
 * muting a bot here stops this client playing its spoken replies, while other
 * devices keep theirs. Not a server preference on purpose ("which voice
 * streams this client will actually play").
 */
interface SpeakerMuteState {
  mutedByBot: Record<string, boolean>;
  setMuted: (bot: string, muted: boolean) => void;
}

export const useSpeakerMuteStore = create<SpeakerMuteState>()(
  persist(
    (set) => ({
      mutedByBot: {},
      setMuted: (bot, muted) => set((s) => {
        const next = { ...s.mutedByBot };
        if (muted) next[bot] = true; else delete next[bot];
        return { mutedByBot: next };
      }),
    }),
    { name: DEVICE_STORE_KEYS.speakerMute, version: 1 },
  ),
);

export function useSpeakerMuted(bot: string | null | undefined): boolean {
  return useSpeakerMuteStore((s) => (bot ? s.mutedByBot[bot] === true : false));
}
