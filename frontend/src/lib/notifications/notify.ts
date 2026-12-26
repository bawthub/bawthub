"use client";

import {
  useNotificationStore,
  type Notification,
  type NotifyOptions,
} from "./useNotificationStore";

/**
 * The imperative notification API (TASK-523) — the thing everything imports.
 *
 * A plain function callable from ANYWHERE, React component or not, because it
 * reaches the store via getState() rather than a hook. That's the whole point:
 *
 *   import { notify } from "@/lib/notifications/notify";
 *
 *   notify.error("Couldn't reach the TTS backend");
 *   notify.info("Nova is speaking on the other pane", { dedupeKey: "speaker-busy" });
 *   const id = notify.success("Saving…", { durationMs: null });
 *   notify.update(id, { message: "Saved" });
 *
 * No hooks to thread, no props, no context — drop it into a catch block ten
 * layers deep and call it.
 */

/** Convenience helpers pin the tone, so callers only pass message + extras. */
type ConvenienceOptions = Omit<NotifyOptions, "tone">;

interface NotifyApi {
  /** Full form — pass any NotifyOptions (tone defaults to "info"). */
  (message: string, opts?: NotifyOptions): string;
  info: (message: string, opts?: ConvenienceOptions) => string;
  success: (message: string, opts?: ConvenienceOptions) => string;
  warning: (message: string, opts?: ConvenienceOptions) => string;
  error: (message: string, opts?: ConvenienceOptions) => string;
  /** Dismiss a banner by the id notify() returned. */
  dismiss: (id: string) => void;
  /** Patch a live banner in place (e.g. "Saving…" → "Saved"). */
  update: (id: string, patch: Partial<Omit<Notification, "id">>) => void;
  /** Clear all banners. */
  clear: () => void;
}

const push = (message: string, opts?: NotifyOptions): string =>
  useNotificationStore.getState().notify(message, opts);

const withTone =
  (tone: NotifyOptions["tone"]) =>
  (message: string, opts?: ConvenienceOptions): string =>
    push(message, { ...opts, tone });

export const notify: NotifyApi = Object.assign(push, {
  info: withTone("info"),
  success: withTone("success"),
  warning: withTone("warning"),
  error: withTone("error"),
  dismiss: (id: string) => useNotificationStore.getState().dismiss(id),
  update: (id: string, patch: Partial<Omit<Notification, "id">>) =>
    useNotificationStore.getState().update(id, patch),
  clear: () => useNotificationStore.getState().clear(),
});
