import { normalizeMessageAuthor } from "./messageAuthor";
import { eventTargetsDisplayedThread } from "./threads/currentDisplayedThread";
import { reorderCommittedReplyAfterSteer } from "./turns/steerReplyOrder";
import { removeUnsentMessage } from "./turns/heldBotMessages";
import { useChatStore } from "./useChatStore";

/** A persisted side-channel message, NOT a new turn or completion. */
export interface SteerMessageEvent {
  _type: "steer_message";
  bot_id: string;
  user_id: string;
  turn_id: string;
  message_id: string;
  session_id: string;
  content: string;
  author?: unknown;
  interrupt_source_message_id?: string | null;
  interrupt_content_offset?: number | null;
  ts: number;
}

export function handleSteerMessage(event: SteerMessageEvent): void {
  if (!event.bot_id || !event.message_id || typeof event.content !== "string" ||
    !eventTargetsDisplayedThread(event.bot_id, event.session_id)) return;

  removeUnsentMessage(event.bot_id, event.message_id);
  const store = useChatStore.getState();
  const existing = store.getBotState(event.bot_id).messages.find(message => message.id === event.message_id);
  const offset = event.interrupt_content_offset;
  const anchored = Boolean(event.interrupt_source_message_id) &&
    typeof offset === "number" && Number.isFinite(offset) && offset >= 0;
  store.upsertMessage(event.bot_id, {
    id: event.message_id,
    role: "user",
    content: event.content,
    timestamp: existing?.timestamp ?? event.ts,
    author: normalizeMessageAuthor(event.author),
    ...(event.turn_id ? { steerTurnId: event.turn_id } : {}),
    ...(anchored ? {
      interruptSourceMessageId: event.interrupt_source_message_id!,
      interruptContentOffset: offset!,
    } : {}),
  });
  if (event.turn_id) reorderCommittedReplyAfterSteer(event.bot_id, event.turn_id);
}
