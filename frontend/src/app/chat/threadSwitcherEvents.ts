
import { emitAppEvent } from "@/lib/appEvents";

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
  return emitAppEvent("app:open-thread-switcher", { botId });
}
