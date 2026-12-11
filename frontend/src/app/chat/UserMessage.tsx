"use client";

import { useState } from "react";
import { Check, Copy, Link2, Trash2 } from "lucide-react";
import { MessageStopButton } from "./turns/MessageStopButton";
import { CoreMarkdown } from "@/lib/MarkdownRenderer";
import {
  emojiizeText,
  hasMarkdownSyntax,
  hasPotentiallyWideMarkdown,
  hasWellFormedCodeSyntax,
  sanitizeMessageContent,
} from "@/lib/chatUtils";
import { BotAvatar } from "./BotAvatar";
import { MessageAuthorHeader } from "./MessageAuthorHeader";
import { useIsOpsApprover } from "./OpsApproverBadge";
import { copyText } from "./clipboard";
import { ForkMessageButton } from "./threads/forkThread";
import { bubbleStyle, getBubbleShapeClass, type BotColorPalette } from "./botColors";
import { useChatBubbleSizeClasses } from "./chatBubbleSize";
import { formatMessageTimestamp } from "./chatTimestamps";
import type { Message, MessageAttachment } from "./useChatStore";
import { imageAttachments } from "./useChatStore";
import AttachmentChip from "./AttachmentChip";
import { ScheduledMessageBadge } from "./ScheduledMessageBadge";
import { ApproverNoticeCard } from "./ApproverNoticeCard";
import { GateRefusalCard } from "./GateRefusalCard";
import { QueuedSteerStatus } from "./QueuedSteerStatus";
import { useQueuedSteers } from "./turns/queuedSteers";
import { SettledOrdinaryQueuedDeliveryStatus } from "./OrdinaryQueuedDeliveryStatus";
import { useOrdinaryQueuedDeliveries } from "./turns/ordinaryQueuedDeliveries";
import type { MessageStreamState } from "./useMessageStreamState";
import type { MessageAuthor } from "./messageAuthor";

interface UserMessageProps {
  message: Message;
  author: MessageAuthor;
  palette: BotColorPalette | null;
  isSelf: boolean;
  /** Right-side placement, separate from viewer ownership of message actions. */
  isOutgoing: boolean;
  streamState: MessageStreamState;
  onDelete?: (id: string) => void;
  onAbort?: () => void;
  /** Bot whose in-flight Stop puts ``onAbort``'s button in its pending state. */
  stopBotId?: string;
  /** The turn ``onAbort`` stops; when set, only that turn's Stop pends the button. */
  stopTurnId?: string | null;
  onLinkToTask?: (messageId: string) => void;
  onOpenLightbox?: (attachments: MessageAttachment[], index: number) => void;
}

export function UserMessage({
  message,
  author,
  palette,
  isSelf,
  isOutgoing,
  streamState,
  onDelete,
  onAbort,
  stopBotId,
  stopTurnId,
  onLinkToTask,
  onOpenLightbox,
}: UserMessageProps) {
  const contentWithEmoji = emojiizeText(sanitizeMessageContent(message.content || ""));
  const hasWideContent = hasPotentiallyWideMarkdown(contentWithEmoji);
  const hasMarkdown = hasMarkdownSyntax(contentWithEmoji) && hasWellFormedCodeSyntax(contentWithEmoji);
  const shouldAnimate = message.animate !== false;
  const timestamp = formatMessageTimestamp(message.timestamp);
  const [copiedMsg, setCopiedMsg] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const queuedSteerState = useQueuedSteers((store) => message.id ? store.messages[message.id]?.state : undefined);
  const ordinaryQueued = useOrdinaryQueuedDeliveries((store) => message.id ? store.messages[message.id] : undefined);
  const mayStillDeliver = (queuedSteerState && !["cancelled", "started", "completed"].includes(queuedSteerState)) || !!ordinaryQueued;
  const bubbleSize = useChatBubbleSizeClasses();
  // A bot-authored bubble (inter-bot message) shows the grant on its avatar,
  // the one place a message shows it (TASK-1647).
  const opsApprover = useIsOpsApprover(author.entityType === "bot" ? author.entityId : null);
  const plainContentClass = `whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${bubbleSize.userBody} font-medium text-white [text-shadow:0_1px_0_rgba(0,0,0,0.35)] [font-family:var(--font-ui)]`;
  const markdownContentClass = `markdown-body chat-markdown break-words [overflow-wrap:anywhere] ${bubbleSize.userBody} font-medium text-white [text-shadow:0_1px_0_rgba(0,0,0,0.35)]`;
  const animation = shouldAnimate
    ? isOutgoing ? "animate-slide-in-right" : "animate-slide-in-left"
    : "";
  const alignment = isOutgoing ? "justify-end" : "justify-start";
  const direction = isOutgoing ? "flex-row-reverse" : "flex-row";
  const textAlignment = isOutgoing ? "text-right" : "text-left";
  const footerAlignment = isOutgoing ? "justify-end ml-auto" : "justify-start mr-auto";

  return (<>
    <div className={`group flex ${alignment}`}>
      <div
        className={`flex items-start gap-2.5 sm:gap-3 ${direction} ${
          hasWideContent ? "max-w-[98%] sm:max-w-[94%]" : "max-w-[90%] sm:max-w-[80%]"
        }`}
      >
        {/* TASK-1699: the offset sits on a wrapper. BotAvatar's className styles
            only the inner bubble, so a margin there slid it inside the mark's box.
            Seal only, no ring, so every bot's bubble avatar lines up the same. */}
        {palette && <div className="mt-4 shrink-0">
          <BotAvatar
            size="lg"
            avatar={author.avatar}
            avatarRender={author.avatarRender}
            entityType={author.entityType ?? "unknown"}
            palette={palette}
            opsApprover={opsApprover ? "seal" : false}
          />
        </div>}
        <div className={`min-w-0 flex-1 ${textAlignment}`}>
          <div className="relative inline-block max-w-full">
            <MessageAuthorHeader
              author={author}
              palette={palette}
              className={`floating-glass-surface chat-author-tab absolute top-0 z-20 rounded-full border px-2 py-0.5 uppercase ${isOutgoing ? "right-0 justify-end" : "left-0 justify-start"}`}
            />
            <div
              className={`relative mt-4 inline-block max-w-full overflow-hidden ${bubbleSize.bubblePadding} text-left ${palette ? `ring-1 ring-inset ring-slate-950/45 ${getBubbleShapeClass(isOutgoing)}` : ""} ${animation}`}
              style={palette ? bubbleStyle(palette, false) : undefined}
            >
              <div className="relative z-10 min-w-0">
                <ScheduledMessageBadge message={message} />
                <ApproverNoticeCard message={message} />
              {message.attachments && message.attachments.length > 0 ? (
                <div className="mb-2 flex flex-wrap gap-2">
                  {message.attachments.map((attachment) => {
                    // TASK-847: file attachments render as chips; the
                    // lightbox only ever sees the image subset.
                    if (attachment.kind !== "image") {
                      return <AttachmentChip key={attachment.assetId} attachment={attachment} />;
                    }
                    const attachments = imageAttachments(message.attachments);
                    const index = attachments.indexOf(attachment);
                    return (
                      <button
                        type="button"
                        key={attachment.assetId}
                        onClick={() => onOpenLightbox?.(attachments, index)}
                        className="block overflow-hidden rounded-lg border border-white/10 transition-colors hover:border-white/25 focus:outline-none focus:ring-2 focus:ring-blue-400/50"
                        aria-label={`Open attached image ${index + 1} of ${attachments.length}`}
                      >
                        <img
                          src={attachment.urls.thumb ?? attachment.urls.original}
                          alt={`Attached image ${index + 1}`}
                          width={attachment.width ?? undefined}
                          height={attachment.height ?? undefined}
                          className="block max-h-[200px] max-w-[200px] object-cover"
                          loading="lazy"
                          draggable={false}
                        />
                      </button>
                    );
                  })}
                </div>
              ) : message.imageDataUrls && message.imageDataUrls.length > 0 ? (
                <div className="mb-2 flex flex-wrap gap-2">
                  {message.imageDataUrls.map((url, index) => (
                    <img
                      key={url}
                      src={url}
                      alt={`Attached image ${index + 1}`}
                      className="max-h-[200px] max-w-[200px] rounded-lg border border-white/10 object-cover"
                      loading="lazy"
                    />
                  ))}
                </div>
              ) : null}
                {hasMarkdown ? (
                  <CoreMarkdown content={contentWithEmoji} className={markdownContentClass} />
                ) : (
                  <div className={plainContentClass}>
                    {contentWithEmoji || (streamState.isStreaming ? " " : "...")}
                  </div>
                )}
              </div>
            </div>
          </div>
          {isSelf && message.id && message.gateRefusal && <GateRefusalCard messageId={message.id} refused={message.gateRefusal} />}
          {isSelf && message.id && <QueuedSteerStatus messageId={message.id} onDelete={onDelete} />}
          {isSelf && message.id && ordinaryQueued && <SettledOrdinaryQueuedDeliveryStatus messageId={message.id} entry={ordinaryQueued} />}
          <div className={`mt-1 flex items-center gap-x-3 px-1 ${isOutgoing ? "justify-end" : "justify-start"}`}>
            <div className={`flex shrink-0 items-center gap-x-2 ${footerAlignment}`}>
              {timestamp && (
                <span className="whitespace-nowrap text-caption text-white/36" title={timestamp.full}>
                  {timestamp.short}
                </span>
              )}
              {/* TASK-3024: buttons hidden mid-turn keep their space, so the
                  right-aligned row (and its time) doesn't shift on every send. */}
              {message.content && (
                <button
                  type="button"
                  disabled={streamState.isStreaming}
                  aria-hidden={streamState.isStreaming || undefined}
                  tabIndex={streamState.isStreaming ? -1 : undefined}
                  onClick={async () => {
                    if (await copyText(message.content)) {
                      setCopiedMsg(true);
                      setTimeout(() => setCopiedMsg(false), 2000);
                    }
                  }}
                  className={`rounded p-0.5 text-white/30 transition-colors hover:text-white/70 ${streamState.isStreaming ? "invisible" : ""}`}
                  title="Copy message"
                >
                  {copiedMsg
                    ? <Check className="h-3 w-3 text-emerald-400" />
                    : <Copy className="h-3 w-3" />}
                </button>
              )}
              <ForkMessageButton messageId={message.id} />
              {onLinkToTask && isSelf && message.id && (
                <button
                  type="button"
                  disabled={streamState.isStreaming}
                  aria-hidden={streamState.isStreaming || undefined}
                  tabIndex={streamState.isStreaming ? -1 : undefined}
                  onClick={() => onLinkToTask(message.id!)}
                  className={`rounded p-0.5 text-white/30 transition-colors hover:text-cyan-300 ${streamState.isStreaming ? "invisible" : ""}`}
                  title="Link this turn to a task"
                  aria-label="Link this turn to a task"
                >
                  <Link2 className="h-3 w-3" />
                </button>
              )}
              {/* Stop takes Delete's slot while the turn runs. */}
              {onAbort ? (
                <MessageStopButton botId={stopBotId} turnId={stopTurnId} onAbort={onAbort}
                  className="rounded p-0.5 text-red-400/70 transition-colors hover:text-red-300" />
              ) : onDelete && message.id && (streamState.isStreaming || mayStillDeliver) ? (
                <span aria-hidden className="invisible rounded p-0.5"><Trash2 className="h-3 w-3" /></span>
              ) : onDelete && message.id && (
                <button
                  type="button"
                  onClick={() => {
                    if (confirmDelete) {
                      onDelete(message.id!);
                      setConfirmDelete(false);
                    } else {
                      setConfirmDelete(true);
                      setTimeout(() => setConfirmDelete(false), 3000);
                    }
                  }}
                  className={`rounded p-0.5 transition-colors ${
                    confirmDelete
                      ? "animate-pulse text-red-400"
                      : "text-white/30 hover:text-red-400/70"
                  }`}
                  title={confirmDelete ? "Tap again to confirm delete" : "Delete message"}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  </>);
}
