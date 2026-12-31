import { viewerTimeZone } from "@/lib/viewerTimeZone";
import type { AnimationChoice } from "@/app/avatar/useAnimationCatalog";
import type { StartStreamParams } from "./streamTypes";

/** What one send posts to /api/chat. */
export function chatRequestBody(
  params: StartStreamParams,
  assistantMessageId: string,
  avatar: { visible: boolean; animations: readonly AnimationChoice[] },
) {
  const { userMessage, requestMessages, sessionId, lane } = params;
  // Attachments travel by asset id, uploaded beforehand (/api/chat/uploads), on
  // the message itself; llm-bawt resolves them at the model call (TASK-225/228).
  const attachmentIds = userMessage.attachmentIds?.length ? userMessage.attachmentIds : undefined;
  // Normal chat sends only the latest message; callers with their own context
  // pass the full list and ask the route to forward it.
  const messages = requestMessages?.length ? requestMessages : [{
    role: userMessage.role,
    // TASK-3360: a private bot's attachments ride the message itself.
    content: userMessage.inlineParts?.length
      ? [{ type: "text", text: userMessage.content }, ...userMessage.inlineParts]
      : userMessage.content,
    ...(attachmentIds ? { attachment_ids: attachmentIds } : {}),
  }];
  return {
    messages,
    botId: params.botId,
    user: params.userId,
    // llm-bawt keeps it as this user's zone: reminders and bots go by it.
    time_zone: viewerTimeZone(),
    inject_user_prefix: params.injectUserPrefix ?? false,
    // True when "Speak responses" is on for this bot (TASK-2428). llm-bawt then
    // asks for speak-friendly prose; for agents it stamps
    // chat.agent_voice_prefix and uses request tts_mode alone (no bot.tts_mode
    // double-dose). Real voice turns reach agents via the voice backend's
    // session.update, not this path.
    tts_mode: params.ttsMode ?? false,
    avatar_visible: avatar.visible,
    ...(avatar.visible && avatar.animations.length > 0 ? { animations: avatar.animations } : {}),
    augment_memory: params.augmentMemory ?? true,
    forward_full_message_list: params.forwardFullMessageList ?? false,
    // Saved as turn_log.trigger_message_id, so /v1/tool-calls joins back to
    // history on resume after a hard refresh.
    user_message_id: userMessage.id,
    // The id this live bubble renders under. The backend saves the reply under
    // it, so a reload merges into one bubble instead of two (TASK-217).
    assistant_message_id: assistantMessageId,
    // TASK-269: link a continuation turn back to the question it answers.
    ...(params.parentTurnId ? { parent_turn_id: params.parentTurnId } : {}),
    ...(params.answeredQuestionId ? { answered_question_id: params.answeredQuestionId } : {}),
    // TASK-254: llm-bawt checks ownership and scopes saving and context to it (TASK-251).
    ...(sessionId ? { session_id: sessionId } : {}),
    // TASK-3888: llm-bawt refuses this if the side is no longer open.
    ...(lane === "side" ? { lane } : {}),
    // TASK-2853: Send anyway on a freeze refusal (this one message).
    ...(params.sendPastFreeze ? { send_past_freeze: true } : {}),
    ...(params.afterTurn ? { after_turn: true } : {}),
    ...(params.join ? { join: params.join } : {}),
  };
}
