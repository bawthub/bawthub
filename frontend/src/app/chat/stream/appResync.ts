import { useEffect, useRef } from "react";

/**
 * TASK-1184: the app's one "your data may be stale" signal.
 *
 * Only the app-level stream controller (useUnifiedEventStream) detects wake,
 * network return and reconnects. It emits `app:resync` on every stream
 * `hello`. The server sends `hello` once the resume cursor is claimed, before
 * it replays buffered events, so replay is not a barrier: a refetch may race
 * replayed frames, which is harmless because both converge. Features refresh
 * from their live events plus this signal; they never poll on a timer or attach
 * their own visibilitychange/focus/pageshow/online listeners for data.
 *
 * A foreground return always reconnects the stream (sseResumeLifecycle), so a
 * hidden spell produces exactly one resync once the connection is back. While
 * the server is unreachable there is nothing to refresh from; the resync fires
 * when it answers again.
 */
export const APP_RESYNC_EVENT = "app:resync";

/**
 * Why client state may be stale:
 * - `connect`: the first connection of this page (closes the race between the
 *   initial fetches and the subscription). Skipped when the server confirms it
 *   replayed every event since page load (TASK-3181) and no outage is showing.
 * - `reconnect`: the stream dropped and came back (error or idle watchdog).
 * - `wake`: the tab returned from hidden, bfcache or a focus after a quiet spell.
 * - `online`: the network came back.
 */
export type AppResyncReason = "connect" | "reconnect" | "wake" | "online";

export interface AppResyncDetail {
  reason: AppResyncReason;
  /** Milliseconds the stream was gone or the tab hidden; 0 when unknown. */
  gapMs: number;
}

type Listen = Pick<EventTarget, "addEventListener" | "removeEventListener">;

const REASONS: readonly AppResyncReason[] = ["connect", "reconnect", "wake", "online"];

export function parseAppResync(detail: unknown): AppResyncDetail {
  const raw = (detail ?? {}) as { reason?: unknown; gapMs?: unknown };
  const reason = REASONS.includes(raw.reason as AppResyncReason) ? raw.reason as AppResyncReason : "reconnect";
  const gapMs = typeof raw.gapMs === "number" && Number.isFinite(raw.gapMs) && raw.gapMs > 0 ? raw.gapMs : 0;
  return { reason, gapMs };
}

/** Stream controller only. */
export function emitAppResync(detail: AppResyncDetail, target: EventTarget = window): void {
  target.dispatchEvent(new CustomEvent(APP_RESYNC_EVENT, { detail }));
}

/** Subscribe to resyncs; returns the unsubscribe. */
export function onAppResync(handler: (detail: AppResyncDetail) => void, target?: Listen): () => void {
  const win = target ?? (typeof window === "undefined" ? null : window);
  if (!win) return () => {};
  const listener = (event: Event) => handler(parseAppResync((event as CustomEvent).detail));
  win.addEventListener(APP_RESYNC_EVENT, listener);
  return () => win.removeEventListener(APP_RESYNC_EVENT, listener);
}

/**
 * Drive React Query's "window focus" refetch from app:resync instead of its
 * default raw `visibilitychange` listener, so `refetchOnWindowFocus: true`
 * means "refetch on resync". Calling the handler with no argument makes the
 * focus manager re-announce the document's own visibility without pinning a
 * focused state. Pass `focusManager` from @tanstack/react-query.
 */
export function bindQueryFocusToResync(
  manager: { setEventListener: (setup: (onFocus: (focused?: boolean) => void) => (() => void) | undefined) => void },
  target?: Listen,
): void {
  manager.setEventListener((onFocus) => onAppResync(() => onFocus(), target));
}

/** React wrapper: the latest `handler` runs on every resync while `enabled`. */
export function useAppResync(handler: (detail: AppResyncDetail) => void, enabled = true): void {
  const handlerRef = useRef(handler);
  useEffect(() => { handlerRef.current = handler; });
  useEffect(() => {
    if (!enabled) return;
    return onAppResync((detail) => handlerRef.current(detail));
  }, [enabled]);
}
