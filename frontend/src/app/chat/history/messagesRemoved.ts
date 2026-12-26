import { useChatStore } from "../useChatStore";
import { emitAppEvent } from "@/lib/appEvents";

export interface MessagesRemovedEvent {
  _type: "messages_removed";
  bot_id: string;
  user_id?: string;
  message_ids: string[];
  /** Set when a whole turn was wiped. */
  turn_id?: string | null;
}

/** TASK-3832: stored messages were deleted; drop them from every open chat. */
export function handleMessagesRemoved(event: MessagesRemovedEvent): void {
  if (!event.bot_id || !Array.isArray(event.message_ids)) return;
  useChatStore.getState().dropRemovedMessages(event.bot_id, event.message_ids, event.turn_id ?? undefined);
  emitAppEvent("app:messages-removed", event);
}
