"use client";

import { useEffect } from "react";
import { create } from "zustand";
import { useLiveRefresh } from "../../notifications/liveRefresh";
import { avatarUsable, fetchAvatarHealth } from "./liveAvatarApi";

const FRESH_MS = 10_000;

interface LiveAvatarAvailability {
  available: boolean;
  checkedAt: number;
  check: (force?: boolean) => Promise<void>;
}

/** Shared answer to "does the live avatar service respond?" (TASK-2952). */
export const useLiveAvatarAvailability = create<LiveAvatarAvailability>()((set, get) => ({
  available: false,
  checkedAt: 0,
  check: async (force = false) => {
    if (!force && Date.now() - get().checkedAt < FRESH_MS) return;
    set({ checkedAt: Date.now() });
    set({ available: avatarUsable(await fetchAvatarHealth()) });
  },
}));

/**
 * True only while the live avatar service answers. Unknown, unconfigured or
 * unreachable all read false, so the switch and the avatar surface stay
 * hidden while the renderer's machine is off. Re-checked when a consumer
 * mounts (opening the voice menu, starting a call) and on app resync; never
 * on a timer. The saved per-bot switch is untouched, so it comes back as it
 * was once the service is reachable again.
 */
export function useLiveAvatarAvailable(): boolean {
  const available = useLiveAvatarAvailability((s) => s.available);
  const check = useLiveAvatarAvailability((s) => s.check);
  useEffect(() => { void check(); }, [check]);
  useLiveRefresh(() => { void check(true); }, {});
  return available;
}
