"use client";

import { useEffect } from "react";
import { setCurrentDisplayedThread } from "./currentDisplayedThread";
import { useExternalTurnRegistry } from "./externalTurnRegistry";

/**
 * TASK-709: publish the currently-displayed (bot, session) to the shared
 * module map so SSE handlers running outside React can gate turn_start /
 * turn_complete adoption against what's actually on screen. Also clears
 * the thread's external-turn unread badge on open — the reason the badge
 * existed is now visible. ChatUI owns the (bot, session) derivation and
 * passes it in; this hook only publishes it. On unmount / bot switch,
 * publish null so a background tab isn't left claiming to display the
 * last-selected thread forever.
 */
export function usePublishDisplayedThread(bot: string | null | undefined, thread: string | null | undefined): void {
  useEffect(() => {
    setCurrentDisplayedThread(bot ?? null, thread ?? null);
    if (bot && thread) {
      useExternalTurnRegistry.getState().clearThreadUnread(bot, thread);
    }
    return () => {
      setCurrentDisplayedThread(bot ?? null, null);
    };
  }, [bot, thread]);
}
