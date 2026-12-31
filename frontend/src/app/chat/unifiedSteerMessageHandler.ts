import { normalizeMessageAuthor } from "./messageAuthor";
import { eventTargetsDisplayedThread } from "./threads/currentDisplayedThread";
import { reorderCommittedReplyAfterSteer } from "./turns/steerReplyOrder";
import { heldNeighbour, removeUnsentMessage } from "./turns/heldBotMessages";
import { normalizeHistoryAttachments } from "./history/normalize";
import { absorbJoined } from "./turns/joinedMessages";
import { isGrownFrom } from "./turns/joinedText";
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
  attachments?: unknown;
  /** TASK-4901: the message that was just added to this one. */
  joined_message_id?: string | null;
  ts: number;
  /** When the user sent it, if it waited in a delivery first. */
  sent_at?: number | null;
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
  // TASK-4901: a copy from before another message joined never undoes the join.
  const content = existing && (event.joined_message_id || isGrownFrom(existing.content, event.content)) ? existing.content : event.content;
  const attachments = normalizeHistoryAttachments(event.attachments);
  const joinedTo = existing ? existing.joinedTo : heldNeighbour(event.bot_id, event.message_id);
  store.upsertMessage(event.bot_id, {
    id: event.message_id,
    role: "user",
    content,
    ...(joinedTo ? { joinedTo } : {}),
    ...(!existing && attachments.length ? { attachments } : {}),
    timestamp: existing?.timestamp ?? event.ts,
    author: normalizeMessageAuthor(event.author),
    ...(event.sent_at ? { sentAt: event.sent_at } : {}),
    ...(event.turn_id ? { steerTurnId: event.turn_id } : {}),
    ...(anchored ? {
      interruptSourceMessageId: event.interrupt_source_message_id!,
      interruptContentOffset: offset!,
    } : {}),
  });
  if (event.joined_message_id) absorbJoined(event.bot_id, event.message_id, [event.joined_message_id], { content: event.content, attachments });
  if (event.turn_id) reorderCommittedReplyAfterSteer(event.bot_id, event.turn_id);
}
