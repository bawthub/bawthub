"use client";

import { useCallback } from "react";
import { usePreferences } from "@/lib/preferences";
import type { ChatNavigationMode } from "./ChatNavigatorBar";
import { accountPreferenceDefault } from "@/lib/productDefaults";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

/** Account preference: the history step size, shared across every chat for
 *  the user (TASK-2488). */
export const CHAT_NAVIGATION_MODE_KEY = ACCOUNT_PREF_KEYS.chatNavigationMode;
const MODES: readonly ChatNavigationMode[] = ["page", "messages", "prompts", "turns"];
const shippedMode = accountPreferenceDefault<unknown>(CHAT_NAVIGATION_MODE_KEY, "prompts");
export const DEFAULT_CHAT_NAVIGATION_MODE: ChatNavigationMode =
  MODES.includes(shippedMode as ChatNavigationMode) ? shippedMode as ChatNavigationMode : "prompts";

export function normalizeChatNavigationMode(value: unknown): ChatNavigationMode {
  return MODES.includes(value as ChatNavigationMode)
    ? value as ChatNavigationMode
    : DEFAULT_CHAT_NAVIGATION_MODE;
}

/**
 * The saved mode, its setter, and whether it is settled. Saved values arrive
 * with the server snapshot, so until it loads the value is only the default:
 * the bar holds off rendering then rather than painting Pages and switching.
 * A failed load settles on the default so the bar is never withheld.
 */
export function useChatNavigationModePreference(): {
  mode: ChatNavigationMode;
  setMode: (mode: ChatNavigationMode) => void;
  ready: boolean;
} {
  const { get, set, loading, loadError } = usePreferences();
  const setMode = useCallback((mode: ChatNavigationMode) => set(CHAT_NAVIGATION_MODE_KEY, mode), [set]);
  return {
    mode: normalizeChatNavigationMode(get<unknown>(CHAT_NAVIGATION_MODE_KEY, DEFAULT_CHAT_NAVIGATION_MODE)),
    setMode,
    ready: !loading || loadError,
  };
}
