"use client";

import { useEffect, useState } from "react";
import { create } from "zustand";

/**
 * TASK-3272: the avatar page's conversation is the real chat (ChatUI), not a
 * separate transcript. From this width up it sits in its own pane beside the
 * avatar (WorkspaceSplitLayout), so the model centres in what's left; below it
 * the chat is a bottom sheet. 720px lets a Galaxy Fold's inner screen split in
 * both orientations (~834 and ~925 CSS px) while its cover screen and other
 * phones (~400) keep the sheet. Other workspace routes keep SPLIT_MIN_WIDTH.
 */
export const AVATAR_SPLIT_MIN_WIDTH = 720;
const AVATAR_SPLIT_QUERY = `(min-width: ${AVATAR_SPLIT_MIN_WIDTH}px)`;

export function isAvatarRoute(pathname: string): boolean {
  return pathname === "/avatar" || pathname.startsWith("/avatar/");
}

interface AvatarPaneState {
  /** Bot whose chat the avatar page opened beside it (no pin), or null. Not
   *  persisted: AvatarViewer sets it while its conversation is open. */
  bot: string | null;
  setBot: (slug: string | null) => void;
}

export const useAvatarPane = create<AvatarPaneState>()((set) => ({
  bot: null,
  setBot: (bot) => set({ bot: bot || null }),
}));

/** True when /avatar is wide enough to put the chat beside the avatar. */
export function useAvatarSplitWide(): boolean {
  const [wide, setWide] = useState<boolean>(() => {
    try {
      return typeof window !== "undefined" && window.matchMedia(AVATAR_SPLIT_QUERY).matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(AVATAR_SPLIT_QUERY);
    const onChange = () => setWide(mql.matches);
    onChange();
    mql.addEventListener?.("change", onChange);
    return () => mql.removeEventListener?.("change", onChange);
  }, []);
  return wide;
}
