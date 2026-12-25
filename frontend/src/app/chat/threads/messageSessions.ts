import { create } from "zustand";
import { capEntries } from "@/lib/capEntries";

/** Shared by every bot, so well above the messages a window shows live before a history load. */
const MAX_SESSIONS = 2_000;

/**
 * TASK-2749: session ids learned from live turn events, keyed by exact message
 * id. History rows carry `Message.sessionId` themselves; this covers the live
 * gap before the next history load. Kept apart from the message store so any
 * commit order (start, HTTP commit, completion) finds the same value, and an
 * event without a session never erases one.
 */
interface MessageSessionsStore {
  byKey: Record<string, string>;
  record: (botId: string, messageIds: readonly (string | null | undefined)[], sessionId: string | null | undefined) => void;
}

const key = (botId: string, messageId: string) => `${botId}\u0000${messageId}`;

export const useMessageSessions = create<MessageSessionsStore>((set, get) => ({
  byKey: {},
  record: (botId, messageIds, sessionId) => {
    if (!botId || typeof sessionId !== "string" || !sessionId) return;
    const current = get().byKey;
    let next: Record<string, string> | null = null;
    for (const id of messageIds) {
      if (!id || current[key(botId, id)] === sessionId) continue;
      next ??= { ...current };
      next[key(botId, id)] = sessionId;
    }
    if (next) set({ byKey: capEntries(next, MAX_SESSIONS) });
  },
}));

export function liveMessageSession(byKey: Record<string, string>, botId: string, messageId: string | undefined): string | undefined {
  return messageId ? byKey[key(botId, messageId)] : undefined;
}
