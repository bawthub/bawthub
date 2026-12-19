"use client";

import { useEffect, useId } from "react";
import { clearDisplayedThread, setCurrentDisplayedThread } from "./currentDisplayedThread";
import { useExternalTurnRegistry } from "./externalTurnRegistry";
import { registerFocusSurface } from "../stream/focusRegistry";

/**
 * TASK-709: publish the currently-displayed (bot, session) to the shared
 * module map so SSE handlers running outside React can gate turn_start /
 * turn_complete adoption against what's actually on screen. Also clears
 * the thread's external-turn unread badge on open — the reason the badge
 * existed is now visible. ChatUI owns the (bot, session) derivation and
 * passes it in; this hook only publishes it.
 *
 * TASK-3497: each pane publishes under its own owner id and its cleanup
 * removes only its own claim, so a closed or switched pane stops counting
 * as on screen. The pane also holds its bot in the lite-mode focus set.
 */
export function usePublishDisplayedThread(bot: string | null | undefined, thread: string | null | undefined): void {
  const ownerId = useId();
  useEffect(() => {
    if (!bot) return;
    return registerFocusSurface(ownerId, bot);
  }, [ownerId, bot]);
  useEffect(() => {
    setCurrentDisplayedThread(bot ?? null, thread ?? null, ownerId);
    if (bot && thread) {
      useExternalTurnRegistry.getState().clearThreadUnread(bot, thread);
    }
  }, [bot, thread, ownerId]);
  useEffect(() => () => clearDisplayedThread(bot ?? null, ownerId), [bot, ownerId]);
}
