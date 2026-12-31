import type { ToolActivityCall } from "../activity/agentActivity";
import type { ChatLane } from "../sideChat/sideChatStore";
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
  sessionId?: string | null;
  status: StreamStatus;
  content: string;
  reasoning: string;
  reasoningUpdatedAt: number | null;
  reasoningSegments: ReasoningSegment[];
  userMessage: StreamMessage;
  assistantMessage: StreamMessage;
  pendingActivity: Record<string, ToolActivityCall[]>;
  warnings: string[];
  error?: string;
  /** The stream ended on a protocol terminal ([DONE] or a final
   *  finish_reason), so the reply arrived whole; a bare EOF leaves it unset. */
  protocolComplete?: boolean;
  /** The app stream announced this reply's turn, so the message arrived even if
   *  the request itself never gets an answer (TASK-4261). */
  turnStarted?: boolean;
  startedAt: number;
}

/** One send. */
export interface StartStreamParams {
  botId: string;
  userId: string;
  userMessage: StreamMessage;
  /** Executing bot author for the assistant row. */
  assistantAuthor?: MessageAuthor;
  injectUserPrefix?: boolean;
  ttsMode?: boolean;
  requestMessages?: ChatRequestMessage[];
  forwardFullMessageList?: boolean;
  augmentMemory?: boolean;
  isAgentBot: boolean;
  /** TASK-269: continuation turn answering a deferred AskUserQuestion. */
  parentTurnId?: string;
  answeredQuestionId?: string;
  /** TASK-254: the selected thread. */
  sessionId?: string | null;
  /** TASK-3888: "side" sends to the open side chat in `sessionId`. */
  lane?: ChatLane;
  /** TASK-2853: Send anyway, admitted past a freeze for this one message. */
  sendPastFreeze?: boolean;
  /** TASK-3514: "Send after this turn"; llm-bawt must not steer it into a running turn. */
  afterTurn?: boolean;
  /** TASK-4901: the waiting message this one is drawn in; llm-bawt adds it there if it still waits. */
  join?: string;
  /** Exactly one authoritative delivery outcome (see deliveryOutcome.ts). */
  onDelivery?: DeliverySettler;
  /** Body completion/failure, even when delivery was already admitted.
   * A queued body ends with `queued`, not with a completed reset. */
  onStreamEnd?: DeliverySettler;
  /** TASK-3888: refused inside an accepted stream; nothing was saved or run. */
  onRefused?: (error: Error) => void;
  /** A freeze or hold also counts as refused. Default: side sends only; Main's open chat shows its own notice. */
  refuseOnGate?: boolean;
  /** The sender holds a message that failed this way: drop its stream, show no error. */
  holds?: (error: unknown) => boolean;
}

export interface ChatStreamContextValue {
  streams: Record<string, ActiveStream>;
  activeStream: ActiveStream | null;
  getStreamsForBot: (botId: string) => ActiveStream[];
  startStream: (params: StartStreamParams) => Promise<void>;
  cancelStream: (botId?: string) => void;
  /** Drop a bot's finished/errored streams; with `userMessageId`, only that send's. */
  clearStream: (botId?: string, userMessageId?: string) => void;
}
