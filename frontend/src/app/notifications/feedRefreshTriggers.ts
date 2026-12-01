import { APP_RESYNC_EVENT } from "../chat/stream/appResync";
import { STATE_CHANGED_WINDOW_EVENT, stateTopicsOf, type StateTopic } from "./liveRefresh";

type Listen = Pick<EventTarget, "addEventListener" | "removeEventListener">;

const NOTIFICATIONS_TOPIC: StateTopic = "notifications";

export interface FeedRefreshTriggerDeps {
  win?: Listen;
}

/**
 * Window events that refresh the bell's notification feed (TASK-1672, the
 * TASK-1184 pattern: event-driven refresh plus reconnect reconcile, no polling).
 * Live: `app:turn-complete` (every bot, on the app-level SSE stream) and
 * `notifications:refresh` (a new bell entry was POSTed). Recovery: `app:resync`,
 * which the stream controller emits on connect, reconnect (including the idle
 * watchdog), tab wake, bfcache restore and network return.
 */
export const FEED_REFRESH_EVENTS = [
  "app:turn-complete",
  "notifications:refresh",
  APP_RESYNC_EVENT,
] as const;

export function installFeedRefreshTriggers(refresh: () => void, deps: FeedRefreshTriggerDeps = {}): () => void {
  const win = deps.win ?? window;
  // TASK-1183: llm-bawt stored a bell entry server-side (an ops job start/finish).
  const onState = (event: Event) => {
    if (stateTopicsOf((event as CustomEvent).detail).includes(NOTIFICATIONS_TOPIC)) refresh();
  };
  for (const name of FEED_REFRESH_EVENTS) win.addEventListener(name, refresh);
  win.addEventListener(STATE_CHANGED_WINDOW_EVENT, onState);
  return () => {
    for (const name of FEED_REFRESH_EVENTS) win.removeEventListener(name, refresh);
    win.removeEventListener(STATE_CHANGED_WINDOW_EVENT, onState);
  };
}
