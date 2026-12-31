import { deduplicateMessages } from "../history/messageMerge";
import { normalizeHistoryAttachments } from "../history/normalize";
import { normalizeMessageAuthor } from "../messageAuthor";
import type { Message } from "../messageTypes";
import type { ActiveStream } from "../stream/streamTypes";
import { buildFailedTurnMessage, isFailedTurn, provisionalReplyId, replyText } from "../turns/settleTurn";
import type { TurnCompleteEvent, TurnStartEvent } from "../unifiedEventTypes";

export interface QuickTranscriptInput {
  slug: string;
  historyMessages: Message[];
  messages: Message[];
  /** Prompts and replies of the turns that ran while Quick reply was open. */
  turnRows: Message[];
  botStreams: ActiveStreamLike[];
  /** Bot is mid-turn per the rail's lifecycle sources. */
  busy: boolean;
  /** Live SSE text of the running turn ("" when none). */
  liveContent: string;
}

type ActiveStreamLike = Pick<
  ActiveStream,
  "status" | "content" | "userMessage" | "assistantMessage" | "startedAt"
>;

const hasPictures = (message: Message) => Boolean(message.attachments?.length || message.imageDataUrls?.length);

function messageTimeMs(message: Message): number {
  const ts = message.timestamp;
  if (typeof ts === "number") return ts > 10_000_000_000 ? ts : ts * 1000;
  if (typeof ts === "string") {
    const parsed = new Date(ts).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/** Quick reply's transcript rows. */
export function composeQuickTranscript({
  slug, historyMessages, messages, turnRows, botStreams, busy, liveContent,
}: QuickTranscriptInput): { transcriptMessages: Message[]; liveMessageIds: Set<string> } {
  // Assistant messages still streaming: their html-card fences stay
  // provisional until the stream completes (TASK-1546).
  const live = new Set<string>();
  const streamRows: Message[] = [];
  for (const stream of botStreams) {
    streamRows.push(stream.userMessage);
    if (stream.content.trim()) {
      streamRows.push({
        id: stream.assistantMessage.id,
        role: "assistant",
        content: stream.content,
        timestamp: stream.assistantMessage.timestamp,
      });
      if (stream.status === "streaming") live.add(stream.assistantMessage.id);
    } else if (stream.status === "streaming" || stream.status === "admitting") {
      streamRows.push({
        id: `${stream.assistantMessage.id}:pending`,
        role: "assistant",
        content: "Thinking",
        timestamp: new Date(stream.startedAt).toISOString(),
      });
    }
  }
  // One row per id; a reply's text comes from its last copy, so the saved ones
  // (the turn's own end event, then history) go last.
  const sorted = deduplicateMessages([...messages, ...streamRows, ...turnRows, ...historyMessages])
    .filter((message) => (message.role === "user" || message.role === "assistant")
      && (message.content.trim() || hasPictures(message)))
    .sort((a, b) => messageTimeMs(a) - messageTimeMs(b));
  // An SSE-driven turn (queued agent send, or one started elsewhere) has no
  // local stream: show its live text, or "Thinking", as the newest reply.
  const localActive = botStreams.some((stream) => stream.status === "streaming" || stream.status === "admitting");
  const tailMs = sorted.length > 0 ? messageTimeMs(sorted[sorted.length - 1]) + 1 : 0;
  if (!localActive && busy) {
    const id = `quick-live:${slug}`;
    sorted.push({
      id,
      role: "assistant",
      content: liveContent.trim() ? liveContent : "Thinking",
      timestamp: new Date(tailMs).toISOString(),
    });
    if (liveContent.trim()) live.add(id);
  }
  return { transcriptMessages: sorted.slice(-30), liveMessageIds: live };
}

/** The prompt a turn_start names, or null when it carries none. */
export function startedPrompt(event: TurnStartEvent): Message | null {
  const attachments = normalizeHistoryAttachments(event.attachments);
  if (event.role !== "user" || !event.trigger_message_id || (!event.content?.trim() && !attachments.length)) return null;
  return {
    id: event.trigger_message_id, role: "user", content: event.content ?? "", timestamp: event.ts,
    ...(attachments.length ? { attachments } : {}),
  };
}

/** A finished turn's reply, under the id history saves it with. `partialText`
 *  is the live text so far, for an end event without the final text. */
export function finishedReply(event: TurnCompleteEvent, partialText: string): Message | null {
  const id = event.assistant_message_id || provisionalReplyId(event.turn_id);
  const attachments = normalizeHistoryAttachments(event.attachments);
  const timestamp = event.ts;
  const author = event.assistant_author ? { author: normalizeMessageAuthor(event.assistant_author) } : {};
  if (isFailedTurn(event)) {
    return {
      ...buildFailedTurnMessage({
        messages: [], turnId: event.turn_id, serverId: id, partialText, partialReasoning: "",
        now: () => new Date(timestamp * 1000).toISOString(),
      }, { responseText: event.response_text, errorText: event.error_text }),
      ...author,
      ...(attachments.length ? { attachments } : {}),
    };
  }
  const content = replyText({ final: event.response_text, partial: partialText });
  if (!content.trim() && !attachments.length) return null;
  return { id, role: "assistant", content, timestamp, ...author, ...(attachments.length ? { attachments } : {}) };
}
