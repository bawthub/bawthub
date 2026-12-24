import type { ActiveStream } from "./ChatStreamContext";
import type { TurnCompleteEvent } from "../unifiedEventTypes";
import { useChatStore } from "../useChatStore";
import { eventTargetsDisplayedThread } from "../threads/currentDisplayedThread";
import { buildAssistantCommitPatch } from "./buildAssistantCommitPatch";
import { findTurnReply, provisionalReplyId, replyText } from "../turns/settleTurn";
import { markStreamDelivered } from "./deliveredStreams";

/** Match a transport by durable identity, never by bot alone or the selected pane. */
export function streamMatchesTerminal(stream: ActiveStream, event: TurnCompleteEvent): boolean {
  if (stream.botId !== event.bot_id) return false;
  if (stream.sessionId && event.session_id && stream.sessionId !== event.session_id) return false;
  if (event.assistant_message_id) return stream.assistantMessageId === event.assistant_message_id;
  const bot = useChatStore.getState().getBotState(event.bot_id);
  if (bot.turnToMessageId[event.turn_id] !== stream.userMessageId) return false;
  // A continuation can share the trigger. Without an assistant id, don't kill
  // its transport on the strength of that ambiguous message mapping.
  return !(useChatStore.getState().activeTurnsByBot[event.bot_id] ?? []).some(
    (id) => id !== event.turn_id && bot.turnToMessageId[id] === stream.userMessageId,
  );
}

/** Runs in the provider, including when no ChatUI is mounted. Flush before
 * aborting so even tokens still queued for rAF survive the terminal handoff. */
export function retireTerminalStreams(
  event: TurnCompleteEvent,
  streams: Record<string, ActiveStream>,
  controllers: Record<string, AbortController>,
  flushes: Record<string, () => void>,
): string[] {
  const retired: string[] = [];
  for (const [key, candidate] of Object.entries(streams)) {
    if (!streamMatchesTerminal(candidate, event)) continue;
    flushes[key]?.();
    const stream = streams[key];
    const store = useChatStore.getState();
    store.setTurnMessageMapping(event.bot_id, event.turn_id, stream.userMessageId);
    const completion = store.turnCompletions[`${event.bot_id}:${event.turn_id}`];
    if (eventTargetsDisplayedThread(event.bot_id, event.session_id)) {
      const messages = store.getBotState(event.bot_id).messages;
      const existing = findTurnReply(messages, { turnId: event.turn_id, assistantId: stream.assistantMessageId });
      const content = replyText({ final: event.response_text, committed: stream.content, partial: existing?.content });
      const hasTools = store.getBotState(event.bot_id).activityByMessageId[stream.userMessageId]?.some(call => call.turnId === event.turn_id)
        || Object.values(stream.pendingActivity).some(calls => calls.length > 0);
      if (content || stream.reasoning || completion?.changedFiles || hasTools) {
        store.upsertMessage(event.bot_id, buildAssistantCommitPatch({
          id: stream.assistantMessageId,
          content,
          timestamp: stream.assistantMessage.timestamp,
          replyToMessageId: stream.userMessageId,
          completedAt: event.ts,
          reasoning: stream.reasoning || existing?.reasoning,
          reasoningSegments: stream.reasoningSegments,
          author: stream.assistantMessage.author,
          tokenUsage: completion?.tokenUsage ?? undefined,
          changedFiles: completion?.changedFiles ?? undefined,
          attachments: completion?.attachments ?? undefined,
        }));
        // A lean completion may have provisionally committed the SSE partial
        // before this HTTP transport supplied its canonical assistant UUID.
        if (stream.assistantMessageId !== provisionalReplyId(event.turn_id)) {
          store.removeMessage(event.bot_id, provisionalReplyId(event.turn_id));
        }
        if (completion?.changedFiles) store.clearLiveChangedFiles(event.bot_id, event.turn_id);
        // TASK-2767: only the event's authoritative final text proves the whole
        // reply was committed; a transport prefix (dropped or lean) doesn't.
        if (event.response_text?.trim()) markStreamDelivered(event.bot_id, stream.assistantMessageId, event.response_text);
      }
    }
    // Preserve HTTP-only tool starts but settle this stream's calls. The merge
    // keeps any real tool_end results already received over unified SSE.
    store.mergeActivity(event.bot_id, Object.fromEntries(Object.entries(stream.pendingActivity)
      .map(([id, calls]) => [id, calls.map((call) => ({ ...call, turnId: event.turn_id, status: call.status === "pending" ? "interrupted" as const : call.status }))])));
    const controller = controllers[key];
    delete controllers[key];
    delete flushes[key];
    delete streams[key];
    controller?.abort();
    retired.push(key);
  }
  return retired;
}
