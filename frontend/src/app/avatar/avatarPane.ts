"use client";

import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { create } from "zustand";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { SPLIT_WIDE_QUERY, useSplitView } from "../chat/useSplitView";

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
  /** Bumped to ask AvatarViewer to close its conversation (the Chat menu's
   *  Avatar layout). */
  closeSeq: number;
  requestClose: () => void;
  /** Bumped to ask AvatarViewer to open its conversation (the Chat menu's
   *  Both layout). */
  openSeq: number;
  requestOpen: () => void;
  /** TASK-3927: pinned and extra chats step aside on the avatar page, so it
   *  shows only its own bot. They stay pinned and show again elsewhere. Kept
   *  on this device; pinning a bot or adding a pane brings them back. */
  aside: boolean;
  setAside: (aside: boolean) => void;
}

function readAside(): boolean {
  return readDevicePreference(DEVICE_PREF_KEYS.avatarChatsAside) === "1";
}

export const useAvatarPane = create<AvatarPaneState>()((set) => ({
  bot: null,
  setBot: (bot) => set({ bot: bot || null }),
  closeSeq: 0,
  requestClose: () => set((state) => ({ closeSeq: state.closeSeq + 1 })),
  openSeq: 0,
  requestOpen: () => set((state) => ({ openSeq: state.openSeq + 1 })),
  aside: readAside(),
  setAside: (aside) => {
    writeDevicePreference(DEVICE_PREF_KEYS.avatarChatsAside, aside ? "1" : null);
    set({ aside });
  },
}));

/**
 * Whether the avatar page shows its conversation (Both) or not (Avatar). One
 * choice per device, whichever bot is showing (TASK-3941), so /avatar reopens
 * the way it was left and switching bots never changes it.
 */
export function avatarChatRemembered(): boolean {
  return readDevicePreference(DEVICE_PREF_KEYS.avatarChatOpen) === "1";
}

export function rememberAvatarChat(open: boolean): void {
  writeDevicePreference(DEVICE_PREF_KEYS.avatarChatOpen, open ? "1" : null);
}

/** TASK-3272: beside the avatar the pinned chat is the conversation, so choosing
 *  another bot there moves the pin; the avatar follows it via the URL. A pin
 *  that stepped aside (TASK-3927) is left alone. */
export function switchPinBesideAvatar(slug: string): void {
  const { pinnedBot, setPinnedBot } = useSplitView.getState();
  if (pinnedBot && !useAvatarPane.getState().aside && window.matchMedia(SPLIT_WIDE_QUERY).matches) setPinnedBot(slug);
}

/** Arrange the avatar page (TASK-3927), whether it is open now or about to be. */
export function arrangeAvatarPage(to: { conversation: boolean; aside: boolean }): void {
  rememberAvatarChat(to.conversation);
  const pane = useAvatarPane.getState();
  pane.setAside(to.aside);
  if (to.conversation) pane.requestOpen();
  else pane.requestClose();
}

/**
 * TASK-3645: Studio sits beside the model (floating panel at the right) when
 * the model fits next to it, else it's a bottom sheet. The model is tall and
 * narrow, so the width it needs scales with height, not a fixed breakpoint.
 * Measured on the avatar's own area, which a chat beside it makes narrower
 * than the window (TASK-3932).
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

export function useStudioSide(area: RefObject<HTMLElement | null>): boolean {
  const [side, setSide] = useState(false);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const read = () => setSide(studioFitsBeside(el.clientWidth, el.clientHeight));
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [area]);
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
  const n = parseFloat(readDevicePreference(DEVICE_PREF_KEYS.chatSplitRatio) ?? "");
  return Number.isNaN(n) ? 55 : Math.min(70, Math.max(30, n));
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
