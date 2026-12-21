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

/**
 * TASK-3645: Studio sits beside the model (floating panel at the right) when
 * the model fits next to it, else it's a bottom sheet. The model is tall and
 * narrow, so the width it needs scales with height, not a fixed breakpoint.
 * STUDIO_SIDE_SHIFT is how far the model moves left so it centres in what the
 * panel leaves (22rem panel + 0.75rem gap, halved).
 */
export const STUDIO_PANEL_PX = 352 + 12;
const MODEL_WIDTH_PER_HEIGHT = 0.45;
export const STUDIO_SIDE_SHIFT = STUDIO_PANEL_PX / 2;

export function studioFitsBeside(width: number, height: number): boolean {
  if (width < 640) return false;
  return width - STUDIO_PANEL_PX - 24 >= height * MODEL_WIDTH_PER_HEIGHT;
}

export function useStudioSide(): boolean {
  const read = () => typeof window !== "undefined" && studioFitsBeside(window.innerWidth, window.innerHeight);
  const [side, setSide] = useState<boolean>(read);
  useEffect(() => {
    const on = () => setSide(read());
    on();
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return side;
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

/**
 * TASK-3654: chat panes that fit on the avatar page's chat side (the split's
 * left share of the window, `chat-split-ratio`, default 55%), so the avatar
 * keeps its space. 0 below the avatar split width, where no pane is shown.
 */
export function avatarChatSidePanes(windowWidth: number, chatPct: number): number {
  if (!(windowWidth >= AVATAR_SPLIT_MIN_WIDTH)) return 0;
  return Math.max(1, Math.min(4, Math.floor((windowWidth * chatPct) / 100 / 360)));
}

function readChatPct(): number {
  try {
    const n = parseFloat(localStorage.getItem("chat-split-ratio") ?? "");
    if (!Number.isNaN(n)) return Math.min(70, Math.max(30, n));
  } catch { /* ignore */ }
  return 55;
}

/** Live avatarChatSidePanes for this window; `pct` overrides the stored ratio. */
export function useAvatarChatSidePanes(pct?: number): number {
  const [w, setW] = useState(() => (typeof window === "undefined" ? 0 : window.innerWidth));
  useEffect(() => {
    const onResize = () => setW(window.innerWidth);
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return avatarChatSidePanes(w, pct ?? readChatPct());
}
