import { chatDebug } from "../chatDebug";
import { threadScopeKey, useThreadStore } from "./useThreadStore";

/**
 * TASK-257: a /new (or explicit session reset) rotated this bot's durable
 * thread server-side. Deterministic signal — no text-matching "/new", no
 * turn_complete ordering dependence. Continuous views need nothing (the new
 * thread IS the tail); refresh the conversation list only if it's already
 * loaded so the switcher shows the fresh thread without a reopen.
 */
export function handleThreadSwitched(
  data: { bot_id?: string; user_id?: unknown; new_session_id?: unknown; source?: unknown },
  viewerId: string | null,
): void {
  chatDebug("sse", data.bot_id ?? "global", {
    event: "thread_switched",
    newSessionId: data.new_session_id,
    source: data.source,
  });
  const user = (typeof data.user_id === "string" && data.user_id) || viewerId;
  if (data.bot_id && useThreadStore.getState().loadedBots[threadScopeKey(data.bot_id, user)]) {
    void useThreadStore.getState().hydrateThreads(data.bot_id, user, { force: true });
  }
}
