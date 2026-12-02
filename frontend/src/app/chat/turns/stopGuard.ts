/** Composer Stop press guard (TASK-2681).
 *
 * On a phone, an idle chat's "New chat" button and a busy chat's Stop share the
 * same slot at the right of the composer row. Opening a busy chat swaps Stop
 * in under the finger, so a tap aimed at whatever was there a moment ago (or
 * at the previous chat's control) lands on Stop and holds the bot's queue.
 * The same happens when the app wakes already on a busy chat, or the row
 * relayouts on an unfold or rotation. A Stop press only counts once the
 * button has sat still on screen long enough to be seen; earlier presses are
 * dropped. A deliberate Stop is unaffected. */
import type { StopProvenance } from "./stopTurn";

/** How long a Stop ignores presses after it appears, the app wakes or the
 * row relayouts. It covers a tap already on its way when the layout changed,
 * including the 1 s tap from the DEV repro, while a deliberate press on a
 * button the user can see is dropped at most once. */
export const STOP_SETTLE_MS = 1200;

/** Whether a press at ``now`` is deliberate, given when the Stop last
 * appeared or moved (``settledFrom``; null until the button has painted). */
export function isSettledStopPress(settledFrom: number | null, now: number): boolean {
  return settledFrom !== null && now - settledFrom >= STOP_SETTLE_MS;
}

/** Describe a Stop click for the abort audit. A click with ``detail === 0``
 * came from the keyboard (Enter or Space on the focused button). */
export function stopPressProvenance(
  event: Pick<MouseEvent, "detail"> & { pointerType?: string },
  { now, chatOpenedAt, shownAt, resumedAt }: {
    now: number; chatOpenedAt: number | null; shownAt: number | null; resumedAt: number | null;
  },
): StopProvenance {
  const keyboard = event.detail === 0;
  const since = (at: number | null) => (at === null ? null : Math.max(0, Math.round(now - at)));
  return {
    input: keyboard ? "keyboard" : "pointer",
    pointer_type: keyboard ? null : event.pointerType || null,
    chat_open_ms: since(chatOpenedAt),
    visible_ms: since(shownAt),
    resumed_ms: since(resumedAt),
  };
}
