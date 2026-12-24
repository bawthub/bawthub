import type { ToolActivityCall } from "../activity/agentActivity";
import type { DeliverySettler } from "./deliveryOutcome";
import type { ReasoningSegment } from "../interleave";
import type { MessageAuthor } from "../messageAuthor";
import type { MessageAttachment } from "../useChatStore";
import type { InlinePart } from "./privateAttachments";

export interface StreamMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  /** Canonical author for optimistic/live rendering. Optional for embedded streams. */
  author?: MessageAuthor;
  /** Base64 data URLs retained only for optimistic local rendering. */
  imageDataUrls?: string[];
  /** MediaStore asset IDs sent to the backend as attachment_ids. */
  attachmentIds?: string[];
  /** Rendered attachment metadata, including stable proxy URLs. */
  attachments?: MessageAttachment[];
  /** TASK-3360: a private bot's attachments, sent as content parts and never stored. */
  inlineParts?: InlinePart[];
}

export interface ChatRequestMessage {
  role: "system" | "user" | "assistant" | "function" | "tool";
  content: string | Array<{ type: string; text?: string; image_url?: { url: string } } | InlinePart> | null;
  name?: string | null;
  attachment_ids?: string[];
}

export type StreamStatus = "admitting" | "idle" | "streaming" | "error";

export interface ActiveStream {
  botId: string;
  userId: string;
  userMessageId: string;
  assistantMessageId: string;
  taskId?: string;
  sessionId?: string | null;
  status: StreamStatus;
  content: string;
  reasoning: string;
  reasoningUpdatedAt: number | null;
  reasoningBreakOffsets: number[];
  reasoningSegments: ReasoningSegment[];
  userMessage: StreamMessage;
  assistantMessage: StreamMessage;
  pendingActivity: Record<string, ToolActivityCall[]>;
  warnings: string[];
  error?: string;
  /** The stream ended on a protocol terminal ([DONE] or a final
   *  finish_reason), so the reply arrived whole; a bare EOF leaves it unset. */
  protocolComplete?: boolean;
  startedAt: number;
}

export interface ChatStreamContextValue {
  streams: Record<string, ActiveStream>;
  activeStream: ActiveStream | null;
  getStreamsForBot: (botId: string) => ActiveStream[];
  startStream: (params: {
    botId: string;
    userId: string;
    userMessage: StreamMessage;
    assistantAuthor?: MessageAuthor;
    injectUserPrefix?: boolean;
    ttsMode?: boolean;
    requestMessages?: ChatRequestMessage[];
    forwardFullMessageList?: boolean;
    augmentMemory?: boolean;
    isAgentBot: boolean;
    parentTurnId?: string;
    answeredQuestionId?: string;
    taskId?: string;
    sessionId?: string | null;
    /** TASK-3888: "side" sends to the open side chat in `sessionId`. */
    lane?: "main" | "side";
    /** TASK-2853: Send anyway, admitted past a freeze for this one message. */
    sendPastFreeze?: boolean;
    /** Exactly one authoritative delivery outcome (see deliveryOutcome.ts). */
    onDelivery?: DeliverySettler;
    /** Body completion/failure, even when delivery was already admitted.
     * A queued body ends with `queued`, not with a completed reset. */
    onStreamEnd?: DeliverySettler;
    onRefused?: (error: Error) => void;
  }) => Promise<void>;
  cancelStream: (botId?: string) => void;
  /** Drop a bot's finished/errored streams; with `userMessageId`, only that send's. */
  clearStream: (botId?: string, userMessageId?: string) => void;
}
