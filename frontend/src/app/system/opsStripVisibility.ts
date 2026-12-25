"use client";

import { create } from "zustand";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

/**
 * TASK-3412: the saved "Show running ops jobs" switch (Settings → Appearance).
 * Off hides the job rows of the system strip; a live freeze or server restart
 * row stays, since those tell the user why actions or replies are held.
 */
export const SHOW_OPS_STRIP_KEY = ACCOUNT_PREF_KEYS.showOpsStrip;
export const DEFAULT_SHOW_OPS_STRIP = true;

/**
 * TASK-3412: the avatar view's "More room" button. While on, both menus fold
 * and the ops job rows hide for this session only; it never changes the saved
 * switch above. Menus stay reachable from their tabs as usual.
 */
export const useMoreRoom = create<{ active: boolean; setActive: (active: boolean) => void }>()((set) => ({
  active: false,
  setActive: (active) => set({ active }),
}));

/** Whether the strip's job rows show, given the saved switch and More room. */
export function opsJobRowsShown(saved: boolean, moreRoom: boolean): boolean {
  return saved && !moreRoom;
}
