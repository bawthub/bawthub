import { useAppStore } from "@/lib/useAppStore";
import { canonicalMessageAuthor, normalizeMessageAuthor } from "../messageAuthor";
import { eventTargetsDisplayedThread } from "../threads/currentDisplayedThread";
import { useMessageSessions } from "../threads/messageSessions";
import { useChatStore } from "../useChatStore";

/** A message the server saved outside a turn, as its stream event carries it. */
export interface SavedMessage {
  id: string; role: "user" | "assistant"; content: string; timestamp: number; session_id: string; tells_message_id?: string | null; author?: unknown;
  /** The message whose reply was being written when this was said, and how much of it there was. */
  interrupt_source_message_id?: string | null; interrupt_content_offset?: number | null;
}

export interface SavedMessageEvent { bot_id?: unknown; user_id?: unknown; message?: SavedMessage | null }

/** Adds the event's message to its chat, when that is the current user's and on screen. */
export function showSavedMessage({ bot_id: bot, user_id: user, message }: SavedMessageEvent): void {
  if (typeof bot !== "string" || typeof user !== "string") return;
  if (user.toLowerCase() !== useAppStore.getState().selectedUser.toLowerCase()) return;
  if (!message?.id || typeof message.content !== "string") return;
  useMessageSessions.getState().record(bot, [message.id], message.session_id);
  if (!eventTargetsDisplayedThread(bot, message.session_id)) return;
  useChatStore.getState().upsertMessage(bot, {
    id: message.id, role: message.role, content: message.content, timestamp: message.timestamp,
    historyTimestamp: message.timestamp, sessionId: message.session_id,
    ...(message.tells_message_id ? { tellsMessageId: message.tells_message_id } : {}),
    ...(message.interrupt_source_message_id ? { interruptSourceMessageId: message.interrupt_source_message_id } : {}),
    ...(message.interrupt_content_offset != null ? { interruptContentOffset: message.interrupt_content_offset } : {}),
    // The event names an author that is neither its person nor its bot, as Narrator.
    // A user line without a sender would show "Unknown participant" until history
    // reloads (TASK-4329).
    author: message.author ? normalizeMessageAuthor(message.author) : message.role === "user" ? canonicalMessageAuthor("user", user) : canonicalMessageAuthor("bot", bot),
  });
}
