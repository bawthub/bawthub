export const OPEN_THREAD_SWITCHER_EVENT = "app:open-thread-switcher";

export interface OpenThreadSwitcherDetail {
  botId?: string;
}

/**
 * Ask any mounted chat surface to open the conversation switcher modal.
 *
 * Returns true when a listener acknowledged the request (a chat page or quick
 * chat is mounted and will show the modal). Returns false when nobody handled
 * it — e.g. on /tools or /tasks where no Composer exists — so callers can fall
 * back to navigating to the full-page threads view instead of silently
 * dispatching into the void.
 */
export function openThreadSwitcher(botId?: string): boolean {
  if (typeof window === "undefined") return false;
  const event = new CustomEvent<OpenThreadSwitcherDetail>(
    OPEN_THREAD_SWITCHER_EVENT,
    { detail: { botId }, cancelable: true },
  );
  // dispatchEvent returns false when a listener called preventDefault() —
  // our "handled" acknowledgement (see useThreadSwitcherControl).
  return !window.dispatchEvent(event);
}
