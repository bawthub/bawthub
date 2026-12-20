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
  /** Bot whose conversation the avatar page has open (no pin): its pane
   *  beside the avatar when wide, its bottom sheet below that. Not persisted:
   *  AvatarViewer sets it while its conversation is open. */
  bot: string | null;
  setBot: (slug: string | null) => void;
  /** Bumped to ask AvatarViewer to close its conversation (TASK-3595: the
   *  Chat menu's checked Text row in an avatar split). */
  closeSeq: number;
  requestClose: () => void;
  /** Bumped to ask AvatarViewer to open its conversation (TASK-3615: the
   *  Chat menu's Text row checked beside Avatar). */
  openSeq: number;
  requestOpen: () => void;
}

export const useAvatarPane = create<AvatarPaneState>()((set) => ({
  bot: null,
  setBot: (bot) => set({ bot: bot || null }),
  closeSeq: 0,
  requestClose: () => set((state) => ({ closeSeq: state.closeSeq + 1 })),
  openSeq: 0,
  requestOpen: () => set((state) => ({ openSeq: state.openSeq + 1 })),
}));

/**
 * TASK-3615: whether Text sits beside Avatar for a bot is remembered per bot
 * on this device, so /avatar reopens the way it was left.
 */
const CHAT_OPEN_KEY = "bawthub:avatar-chat-open:";

export function avatarChatRemembered(bot: string | null): boolean {
  if (!bot) return false;
  try {
    return localStorage.getItem(CHAT_OPEN_KEY + bot) === "1";
  } catch {
    return false;
  }
}

export function rememberAvatarChat(bot: string | null, open: boolean): void {
  if (!bot) return;
  try {
    if (open) localStorage.setItem(CHAT_OPEN_KEY + bot, "1");
    else localStorage.removeItem(CHAT_OPEN_KEY + bot);
  } catch {
    // Storage unavailable (private mode): the choice lasts this visit only.
  }
}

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
