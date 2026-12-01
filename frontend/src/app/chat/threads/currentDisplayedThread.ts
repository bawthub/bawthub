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

const currentByBot = new Map<string, string | null>();

/** Update the on-screen thread for a bot. Pass `null` to signal continuous
 *  view (or unmount). Called from a `ChatUI` effect on `(bot, session)`
 *  change, so it stays in lockstep with the render. */
export function setCurrentDisplayedThread(botId: string | null, sessionId: string | null): void {
  if (!botId) return;
  if (sessionId) currentByBot.set(botId, sessionId);
  else currentByBot.set(botId, null);
}

/** Read the on-screen thread for a bot. Returns `null` for continuous view
 *  or when no pane for that bot is mounted. */
export function getCurrentDisplayedThread(botId: string | null | undefined): string | null {
  if (!botId) return null;
  return currentByBot.get(botId) ?? null;
}

/** True iff a lifecycle event with the given `(bot, session)` targets a
 *  thread currently on screen. Adoption rule:
 *    - event has no session_id (pre-TASK-709 producer, or non-thread-bound
 *      turn) → true (backward-compat: adopt as-is)
 *    - a pane for the bot is on continuous view (`null`) → true (event's
 *      thread is part of the continuous stream the user sees)
 *    - pane displays a specific thread → true iff it equals event session
 *
 *  Explicit false ONLY when a specific different thread is displayed. */
export function eventTargetsDisplayedThread(
  botId: string | null | undefined,
  eventSessionId: string | null | undefined,
): boolean {
  if (!eventSessionId) return true;
  if (!botId) return true;
  const displayed = currentByBot.get(botId);
  if (displayed == null) return true;
  return displayed === eventSessionId;
}

/** Iterate every (bot, sessionOrNull) currently on screen. Used by the
 *  reconnect-recovery pass to hydrate active-turn state for whichever
 *  panes are mounted (a pinned split can display two bots at once). Skips
 *  bots that have never been published — a bot with no mounted pane
 *  contributes nothing to hydrate. */
export function forEachDisplayedThread(
  visitor: (botId: string, sessionId: string | null) => void,
): void {
  for (const [botId, sessionId] of currentByBot.entries()) {
    visitor(botId, sessionId);
  }
}

/** Test-only: reset shared state between test cases. */
export function __resetCurrentDisplayedThreadForTests(): void {
  currentByBot.clear();
}
