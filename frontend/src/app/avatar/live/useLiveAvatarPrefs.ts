"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEVICE_STORE_KEYS } from "@/lib/prefKeys";

/** Per-bot "Live avatar" toggle (TASK-2825), kept in this browser's localStorage. */
interface LiveAvatarPrefs {
  enabledByBot: Record<string, boolean>;
  setEnabled: (bot: string, on: boolean) => void;
  /** Overlay side in px chosen by resizing (TASK-2868); null = default. */
  size: number | null;
  setSize: (size: number | null) => void;
  /** Position the user dragged it to (fractions of free space); null = auto corner. */
  pos: { fx: number; fy: number } | null;
  setPos: (pos: { fx: number; fy: number } | null) => void;
}

export const useLiveAvatarPrefs = create<LiveAvatarPrefs>()(
  persist(
    (set) => ({
      enabledByBot: {},
      size: null,
      setSize: (size) => set({ size }),
      pos: null,
      setPos: (pos) => set({ pos }),
      setEnabled: (bot, on) => set((s) => {
        const next = { ...s.enabledByBot };
        if (on) next[bot] = true; else delete next[bot];
        return { enabledByBot: next };
      }),
    }),
    { name: DEVICE_STORE_KEYS.liveAvatar, version: 1 },
  ),
);

export function useLiveAvatarEnabled(bot: string | null | undefined): boolean {
  return useLiveAvatarPrefs((s) => (bot ? s.enabledByBot[bot] === true : false));
}
