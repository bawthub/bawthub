/**
 * TASK-709: shared "which thread is currently on screen" for a bot.
 *
 * A single browser can display at most one chat pane at a time (route
 * `/chat/<bot>[/session]`). Externally initiated turn lifecycle events —
 * `bots_send_message`, another browser, CLI, dispatch — arrive on a
 * bot-scoped SSE stream and must decide, at handler time, whether the
 * turn's `session_id` matches the on-screen thread for its bot.
 *
 * Doing that decision from a Zustand selector inside `handleTurnStart` is
 * awkward (handlers are plain module functions, not hooks). Reading
 * `window.location.pathname` works but couples the handler to router URL
 * shape. Instead we keep a small module-level map that `ChatUI` updates in
 * a one-line effect whenever the on-screen bot or session changes; handlers
 * read the map synchronously with no React dependency.
 *
 * Semantics:
 *   - `null` (or unset) for a bot means either no pane is open for it OR
 *     the continuous view is open (no explicit thread selection). Both
 *     collapse to the same adoption rule — "there is no per-session filter,
 *     adopt all lifecycle events for this bot as before."
 *   - A string session id means the pane is scoped to that thread; adopt
 *     ONLY events whose `session_id` equals it (or is null, backward-compat).
 *
 * Not persisted; not multi-tab-synced. A background tab that scrolls
 * offscreen is still "displaying" its last-selected thread until unmount.
 */

import { useEffect, useId } from "react";
import { registerFocusSurface } from "../stream/focusRegistry";
import { isLiteMode } from "../stream/liteMode";
import { isPrivateSession, threadShowsSession } from "./privateSessions";

// TASK-3497: owner-keyed. Each mounted pane owns its own entry, so closing
// one pane (or switching it A→B) removes only that pane's claim. A bot with no
// owner has no pane on screen; `null` for an owner means continuous view.
const currentByBot = new Map<string, Map<string, string | null>>();
const DEFAULT_OWNER = "default";

/** Update the on-screen thread for a bot's pane. Pass `null` for continuous
 *  view. Called from a `ChatUI` effect on `(bot, session)` change, so it stays
 *  in lockstep with the render. */
export function setCurrentDisplayedThread(botId: string | null, sessionId: string | null, ownerId: string = DEFAULT_OWNER): void {
  if (!botId) return;
  let owners = currentByBot.get(botId);
  if (!owners) currentByBot.set(botId, (owners = new Map()));
  owners.delete(ownerId); // re-insert so the newest pane wins reads
  owners.set(ownerId, sessionId || null);
}

/** The pane unmounted (or switched bots): drop only its claim. */
export function clearDisplayedThread(botId: string | null, ownerId: string = DEFAULT_OWNER): void {
  if (!botId) return;
  const owners = currentByBot.get(botId);
  if (!owners) return;
  owners.delete(ownerId);
  if (owners.size === 0) currentByBot.delete(botId);
}

/** True while at least one pane for the bot is mounted. */
export function isBotDisplayed(botId: string | null | undefined): boolean {
  return !!botId && currentByBot.has(botId);
}

/** Read the on-screen thread for a bot (newest pane). Returns `null` for
 *  continuous view or when no pane for that bot is mounted. */
export function getCurrentDisplayedThread(botId: string | null | undefined): string | null {
  if (!botId) return null;
  const owners = currentByBot.get(botId);
  if (!owners) return null;
  let last: string | null = null;
  for (const v of owners.values()) last = v;
  return last;
}

/** True iff a lifecycle event with the given `(bot, session)` targets a
 *  thread currently on screen. Adoption rule:
 *    - event has no session_id → true (backward-compat: adopt as-is)
 *    - no pane mounted for the bot → true, unless lite mode is on (then the
 *      bot gets metadata only, TASK-3497) or the session is private
 *    - a pane for the bot is on continuous view (`null`) → true, unless the
 *      session is private (TASK-4075)
 *    - a pane displays exactly that thread → true
 *  Otherwise false. */
export function eventTargetsDisplayedThread(
  botId: string | null | undefined,
  eventSessionId: string | null | undefined,
): boolean {
  if (!botId) return true;
  const owners = currentByBot.get(botId);
  if (!owners) return !isLiteMode() && !isPrivateSession(eventSessionId);
  for (const v of owners.values()) if (threadShowsSession(v, eventSessionId)) return true;
  return false;
}

/** Iterate every (bot, session) currently on screen, one per mounted bot
 *  (newest pane). Used by the reconnect-recovery pass to hydrate
 *  active-turn state for whichever panes are mounted. */
export function forEachDisplayedThread(
  visitor: (botId: string, sessionId: string | null) => void,
): void {
  for (const botId of [...currentByBot.keys()]) visitor(botId, getCurrentDisplayedThread(botId));
}

/**
 * TASK-709: publish the currently-displayed (bot, session) to the shared
 * module map so SSE handlers running outside React can gate turn_start /
 * turn_complete adoption against what's actually on screen. ChatUI owns the
 * (bot, session) derivation and passes it in; this hook only publishes it.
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
  }, [bot, thread, ownerId]);
  useEffect(() => () => clearDisplayedThread(bot ?? null, ownerId), [bot, ownerId]);
}

/** Test-only: reset shared state between test cases. */
export function __resetCurrentDisplayedThreadForTests(): void {
  currentByBot.clear();
}
