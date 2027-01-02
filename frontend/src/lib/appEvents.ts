/**
 * TASK-3984: every message one part of the app sends another through `window`,
 * with its payload. Send with `emitAppEvent` and listen with `onAppEvent`, so a
 * mistyped name or payload fails the typecheck; ESLint refuses the raw calls.
 *
 * Events whose payload is a chat type are declared in src/app/appEventTypes.ts,
 * because src/lib does not import src/app.
 *
 * `unknown` marks a server frame passed on as it arrived
 * (chat/stream/windowRelays): its listener parses it.
 */
export interface AppEvents {
  // This window only.
  "app:active-history-reconcile": { botIds: string[]; userId: string; hydrations?: Promise<void>[]; signal?: AbortSignal };
  "app:bot-rail-bounds": undefined;
  "app:bots-updated": undefined;
  /** This computer's live call goes on with another bot; `from` had it before. */
  "app:call-moved": { botId: string; from: string | null };
  "app:chat-queued": { botId: string; userMessageId: string; deliveryId: string | null };
  "app:open-event-log": undefined;
  "app:provider-balance-saved": undefined;
  /** Feature code uses onAppResync, which can spread its refresh. */
  "app:resync": { reason: "connect" | "reconnect" | "wake" | "online"; gapMs: number };
  /** The person is back on a page that was hidden, and the stream has caught up.
   *  `rereading`: an app:resync just went out, so the lists are being read again.
   *  For what a new visit arranges afresh, never to read data. */
  "app:returned": { rereading: boolean };
  "app:sse-error": { attempt: number };
  "app:sse-long-gap": { gapMs: number; userId: string };
  "app:topic-report-saved": unknown;
  "app:timeline-write": { botId?: string; userId?: string };
  "approvals:refresh": undefined;
  "bawthub:avatar-studio-debug": undefined;
  "bawthub:touch-message-submit": undefined;
  "bot-secrets:changed": undefined;
  "notifications:refresh": undefined;
  "providers:health-refresh": undefined;

  // Server frames, as received.
  "app:auth-settings-changed": unknown;
  "app:avatar-animation": unknown;
  "app:avatar-clip-tuning-changed": unknown;
  "app:avatar-model-changed": unknown;
  "app:avatar-preset-changed": unknown;
  "app:bot-colors-changed": unknown;
  "app:bot-profile-changed": unknown;
  "app:bug-report-changed": unknown;
  "app:call-action": unknown;
  "app:call-setting": unknown;
  "app:campus-changed": unknown;
  "app:changed-files-changed": unknown;
  "app:coming-up-changed": unknown;
  "app:companion-memory-changed": unknown;
  "app:computer-access-changed": unknown;
  "app:away-network-changed": unknown;
  "app:outside-ai-changed": unknown;
  "app:helper-pcs": unknown;
  "app:computer-use": unknown;
  "app:feedback-changed": unknown;
  "app:health-changed": unknown;
  "app:look-at-changed": unknown;
  "app:media-caption-changed": unknown;
  "app:media-library-changed": unknown;
  "app:media-models-changed": unknown;
  "app:notification-changed": unknown;
  "app:ollama-pulls-changed": unknown;
  "app:ops-jobs-live": unknown;
  "app:playground-saved": unknown;
  "app:prompt-schedule-changed": unknown;
  "app:provider-usage": unknown;
  "app:search-settings-changed": unknown;
  "app:services-changed": unknown;
  "app:state-changed": unknown;
  "app:system-event": unknown;
  "app:task-changed": unknown;
  "app:ui-navigate": unknown;
}

export type AppEventName = keyof AppEvents;

/** Events that pass a server frame on as it arrived. */
export type RelayedEventName = { [K in AppEventName]: unknown extends AppEvents[K] ? K : never }[AppEventName];

/** What `onAppEvent` hands its listener as the second argument. */
export interface AppEvent<K extends AppEventName = AppEventName> extends CustomEvent<AppEvents[K]> {
  readonly type: K;
}

export type AppEventSource = Pick<EventTarget, "addEventListener" | "removeEventListener">;

type Payload<K extends AppEventName> = undefined extends AppEvents[K] ? [detail?: AppEvents[K]] : [detail: AppEvents[K]];

/** Send an event. True when a listener claimed it with `event.preventDefault()`. */
export function emitAppEvent<K extends AppEventName>(name: K, ...[detail]: Payload<K>): boolean {
  if (typeof window === "undefined") return false;
  return !window.dispatchEvent(new CustomEvent(name, { detail, cancelable: true }));
}

/** Listen for one event or several; returns the unsubscribe. Does nothing without a window. */
export function onAppEvent<K extends AppEventName>(
  names: K | readonly K[],
  listener: (detail: AppEvents[K], event: AppEvent<K>) => void,
  target?: AppEventSource,
): () => void {
  const source = target ?? (typeof window === "undefined" ? null : window);
  if (!source) return () => {};
  const list = typeof names === "string" ? [names] : names;
  const handle = (event: Event) => listener((event as AppEvent<K>).detail, event as AppEvent<K>);
  for (const name of list) source.addEventListener(name, handle);
  return () => { for (const name of list) source.removeEventListener(name, handle); };
}
