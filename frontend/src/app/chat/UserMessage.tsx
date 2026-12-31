"use client";

import { useContext, useLayoutEffect, useState } from "react";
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
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { MessageAuthorHeader } from "./MessageAuthorHeader";
import { useIsOpsApprover } from "./OpsApproverBadge";
import { copyToClipboard } from "@/lib/clipboard";
import { ForkMessageButton } from "./threads/forkThread";
import { RECEIPT_BUTTONS } from "./turnStatsLayout";
import { bubbleStyle, getBubbleShapeClass, type BotColorPalette } from "./botColors";
import { useChatBubbleSizeClasses } from "./chatBubbleSize";
import { formatMessageTimestamp } from "./chatTimestamps";
import type { Message, MessageAttachment } from "./useChatStore";
import { imageAttachments } from "./useChatStore";
import AttachmentChip from "./AttachmentChip";
import { AttachedImageButton } from "./AttachedImageButton";
import { claimEntryAnimation } from "./localAttachmentPreview";
import { ScheduledMessageBadge } from "./ScheduledMessageBadge";
import { ApproverNoticeCard } from "./ApproverNoticeCard";
import { GateRefusalCard } from "./GateRefusalCard";
import { QueuedSteerStatus } from "./QueuedSteerStatus";
import { useQueuedSteers } from "./turns/queuedSteers";
import { SendNowOutcome, SettledOrdinaryQueuedDeliveryStatus } from "./OrdinaryQueuedDeliveryStatus";
import { useOrdinaryQueuedDeliveries } from "./turns/ordinaryQueuedDeliveries";
import { QueuedMessageFold } from "./QueuedMessageFold";
import { hasAttachment, QueuedRunsContext, useQueuedFolds } from "./turns/queuedRuns";
import { useSendNowClick } from "./turns/sendNowClicks";
import { isSystemNotice } from "./turns/systemNotice";
import type { MessageStreamState } from "./useMessageStreamState";
import type { MessageAuthor } from "./messageAuthor";
import { heardByOpenAIOnly, NarratorOnlyContext } from "./narrator/narratorLine";
import { isCallLiveHandoff } from "./callLiveHandoff";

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
  // TASK-3044: the call's live bubble already sits where this lands; no slide-in.
  // Read once at mount: only the message that replaces the live bubble matches.
  const [callHandoff] = useState(() => isCallLiveHandoff(stopBotId, message.content));
  // TASK-3693: a remount (optimistic → persisted row) must not replay the slide-in.
  const [firstMount] = useState(() => claimEntryAnimation(message.id));
  const shouldAnimate = message.animate !== false && !callHandoff && firstMount;
  const timestamp = formatMessageTimestamp(message.sentAt ?? message.timestamp);
  const [copiedMsg, setCopiedMsg] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const queuedSteerState = useQueuedSteers((store) => message.id ? store.messages[message.id]?.state : undefined);
  const ordinaryQueued = useOrdinaryQueuedDeliveries((store) => message.id ? store.messages[message.id] : undefined);
  // What Send now did, once the message is out of the queue (TASK-4824).
  const click = useSendNowClick(message.id);
  const sentOn = !ordinaryQueued && (click?.state === "sending" || click?.state === "sent") ? click : undefined;
  // TASK-4268: a waiting message folds to one line. One from a bot or the system
  // stays as it is once its turn starts; the user's own opens again. A notice from
  // BawtHub always starts folded.
  const run = useContext(QueuedRunsContext).get(message.id ?? "");
  const waiting = run !== undefined;
  const notice = isSystemNotice(message);
  const waited = useQueuedFolds((store) => !!message.id && message.id in store.open) && !isSelf;
  const folds = (waiting && !hasAttachment(message)) || waited || notice;
  useLayoutEffect(() => { if (folds && waiting && !isSelf && message.id) useQueuedFolds.getState().waited(message.id); }, [folds, waiting, isSelf, message.id]);
  const mayStillDeliver = (queuedSteerState && !["cancelled", "started", "completed"].includes(queuedSteerState))
    || (!!ordinaryQueued && ordinaryQueued.state !== "failed");
  const bubbleSize = useChatBubbleSizeClasses();
  const plainContentClass = userPlainBodyClass(bubbleSize.userBody);
  const markdownContentClass = `markdown-body chat-markdown break-words [overflow-wrap:anywhere] ${bubbleSize.userBody} font-medium text-white [text-shadow:0_1px_0_rgba(0,0,0,0.35)]`;
  const animation = shouldAnimate
    ? isOutgoing ? "animate-slide-in-right" : "animate-slide-in-left"
    : "";
  const footerAlignment = isOutgoing ? "justify-end ml-auto" : "justify-start mr-auto";

  const below = (<>
          {isSelf && message.id && message.gateRefusal && <GateRefusalCard messageId={message.id} refused={message.gateRefusal} />}
          {sentOn && <SendNowOutcome click={sentOn} />}
          {isSelf && message.id && !sentOn && <QueuedSteerStatus messageId={message.id} message={message} onDelete={onDelete} placement="row" />}
          {(isSelf || ordinaryQueued?.fromOther) && message.id && ordinaryQueued && run !== 0 && <SettledOrdinaryQueuedDeliveryStatus messageId={message.id} entry={ordinaryQueued} message={message} align={isOutgoing ? "end" : "start"} run={run} />}
          {!waiting && <div className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 ${isOutgoing ? "justify-end" : "justify-start"}`}>
            {isSelf && message.id && !sentOn && <QueuedSteerStatus messageId={message.id} placement="inline" />}
            {/* TASK-3062: same buttons and text style as the reply's receipt line. */}
            <div data-user-receipt="" className={`flex shrink-0 items-center gap-x-0.5 ${RECEIPT_BUTTONS} [&>span.invisible]:inline-flex [&>span.invisible]:size-7 [&>span.invisible]:items-center [&>span.invisible]:justify-center ${footerAlignment}`}>
              {timestamp && (
                <span className="whitespace-nowrap px-1 text-caption tabular-nums text-white/50" title={timestamp.full}>
                  {timestamp.withDay}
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
                    if (await copyToClipboard(message.content)) {
                      setCopiedMsg(true);
                      setTimeout(() => setCopiedMsg(false), 2000);
                    }
                  }}
                  className={`rounded p-0.5 text-white/60 transition-colors hover:bg-white/[0.08] hover:text-white ${streamState.isStreaming ? "invisible" : ""}`}
                  title="Copy message"
                >
                  {copiedMsg
                    ? <Check className="h-4 w-4 text-emerald-400" />
                    : <Copy className="h-4 w-4" />}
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
                  className={`rounded p-0.5 text-white/60 transition-colors hover:bg-white/[0.08] hover:text-cyan-300 ${streamState.isStreaming ? "invisible" : ""}`}
                  title="Link this turn to a task"
                  aria-label="Link this turn to a task"
                >
                  <Link2 className="h-4 w-4" />
                </button>
              )}
              {/* Stop takes Delete's slot while the turn runs. */}
              {onAbort ? (
                <MessageStopButton botId={stopBotId} turnId={stopTurnId} onAbort={onAbort}
                  className="rounded p-0.5 text-red-400/70 transition-colors hover:text-red-300" />
              ) : onDelete && message.id && (streamState.isStreaming || mayStillDeliver) ? (
                <span aria-hidden className="invisible rounded p-0.5"><Trash2 className="h-4 w-4" /></span>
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
                      : "text-white/60 hover:bg-white/[0.08] hover:text-red-400/80"
                  }`}
                  title={confirmDelete ? "Tap again to confirm delete" : "Delete message"}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>}
  </>);

  const body = (<>
                <ScheduledMessageBadge message={message} />
                <ApproverNoticeCard message={message} />
              {message.attachments && message.attachments.length > 0 ? (
                <div className="mb-2 flex flex-wrap gap-2">
                  {message.attachments.map((attachment, attachmentIndex) => {
                    // TASK-847: file attachments render as chips; the
                    // lightbox only ever sees the image subset.
                    if (attachment.kind !== "image") {
                      return <AttachmentChip key={`file-${attachmentIndex}`} attachment={attachment} uploading={message.uploading} />;
                    }
                    const attachments = imageAttachments(message.attachments);
                    const index = attachments.indexOf(attachment);
                    // TASK-3693: keyed by position, matching the optimistic
                    // branch below, so the upload swap reuses the same <img>.
                    return (
                      <AttachedImageButton
                        key={`image-${index}`}
                        attachment={attachment}
                        index={index}
                        count={attachments.length}
                        uploading={message.uploading}
                        onOpen={() => onOpenLightbox?.(attachments, index)}
                      />
                    );
                  })}
                </div>
              ) : message.imageDataUrls && message.imageDataUrls.some(Boolean) ? (
                <div className="mb-2 flex flex-wrap gap-2">
                  {message.imageDataUrls.filter(Boolean).map((url, index, urls) => (
                    <AttachedImageButton
                      key={`image-${index}`}
                      attachment={{ assetId: `local:${index}`, kind: "image", mimeType: "image/*", urls: { original: url } }}
                      index={index}
                      count={urls.length}
                      uploading={message.uploading}
                    />
                  ))}
                </div>
              ) : null}
                {notice ? (
                  // The original, letter for letter: a notice carries JSON and instructions meant for the bot.
                  <div className={plainContentClass}>{message.content}</div>
                ) : hasMarkdown ? (
                  <CoreMarkdown content={contentWithEmoji} className={markdownContentClass} />
                ) : (
                  <div className={plainContentClass}>
                    {contentWithEmoji || (streamState.isStreaming ? " " : "...")}
                  </div>
                )}
  </>);

  return (
    <NarratorOnlyContext.Provider value={heardByOpenAIOnly(message.id)}>
    <UserBubbleFrame author={author} palette={palette} isOutgoing={isOutgoing} hasWideContent={hasWideContent} animation={animation} below={below}>
      {folds ? <QueuedMessageFold messageId={message.id!} text={contentWithEmoji}
        senderBotId={author.entityType === "bot" ? author.entityId : null} notice={notice ? message.content : null}>{body}</QueuedMessageFold> : body}
    </UserBubbleFrame>
    </NarratorOnlyContext.Provider>
  );
}

/** Row width of a user message: the one width source for sent and live bubbles (TASK-3044). */
export const userMessageRowWidth = (hasWideContent: boolean) =>
  hasWideContent ? "max-w-[98%] wide-chat:max-w-[94%]" : "max-w-[90%] wide-chat:max-w-[80%]";
/** Shape, ring and padding of a user bubble, shared with the call's live bubble. */
export const userBubbleClass = (palette: BotColorPalette | null, isOutgoing: boolean, padding: string) =>
  `relative inline-block own-column:mt-4 max-w-full overflow-hidden ${padding} text-left ${palette ? `ring-1 ring-inset ring-slate-950/45 ${getBubbleShapeClass(isOutgoing)}` : ""}`;
/** Body text of a plain (non-markdown) user bubble. */
export const userPlainBodyClass = (userBody: string) =>
  `whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${userBody} font-medium text-white [text-shadow:0_1px_0_rgba(0,0,0,0.35)] [font-family:var(--font-ui)]`;

/**
 * The user message's frame: row width, avatar, author tab and the bubble. The
 * call's live message (TASK-3044) renders through the same frame so the swap
 * to the sent message changes nothing. `fill` "ghost" keeps the fill at about
 * 35% behind the text. A wide chat or a phone (`own-column`, globals.css) gives
 * the avatar its own column, which also keeps the bubble clear of the bot rail; a
 * narrow pane in a wider window puts it above the bubble with the name, as a reply does.
 */
export function UserBubbleFrame({ author, palette, isOutgoing, hasWideContent, animation = "", fill = "full", bubbleClassName = "", bubbleRef, below, children }: {
  author: MessageAuthor;
  palette: BotColorPalette | null;
  isOutgoing: boolean;
  hasWideContent: boolean;
  animation?: string;
  fill?: "full" | "ghost";
  bubbleClassName?: string;
  bubbleRef?: React.Ref<HTMLDivElement>;
  below?: React.ReactNode;
  children: React.ReactNode;
}) {
  const bubbleSize = useChatBubbleSizeClasses();
  const opsApprover = useIsOpsApprover(author.entityType === "bot" ? author.entityId : null);
  const alignment = isOutgoing ? "justify-end" : "justify-start";
  const direction = isOutgoing ? "flex-row-reverse" : "flex-row";
  const textAlignment = isOutgoing ? "text-right" : "text-left";
  const fillStyle = palette ? bubbleStyle(palette, false) : undefined;
  const ghost = fill === "ghost" && !!fillStyle;
  return (
    <div data-user-row className={`group flex ${alignment}`}>
      <div className={`flex items-start gap-2.5 sm:gap-3 ${direction} ${userMessageRowWidth(hasWideContent)}`}>
        {/* TASK-1699: the offset sits on a wrapper. BotAvatar's className styles
            only the inner bubble, so a margin there slid it inside the mark's box.
            Seal only, no ring, so every bot's bubble avatar lines up the same. */}
        {palette && <div className="mt-4 hidden shrink-0 own-column:block">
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
              showCompactAvatar={!!palette}
              ownColumn
              className={`floating-glass-surface chat-author-tab relative z-20 -mb-1.5 rounded-full border px-2 py-0.5 uppercase own-column:absolute own-column:top-0 own-column:mb-0 ${isOutgoing ? "ml-auto flex-row-reverse own-column:right-0 own-column:flex-row own-column:justify-end" : "own-column:left-0"}`}
            />
            <div
              ref={bubbleRef}
              data-bubble-fill={fill}
              className={`${userBubbleClass(palette, isOutgoing, bubbleSize.bubblePadding)} ${animation} ${bubbleClassName}`}
              style={ghost ? undefined : fillStyle}
            >
              {/* Rounded itself: the call's live ring sets overflow visible (for its
                  glow), so the bubble's clip no longer rounds this fill (TASK-3681). */}
              {ghost && <div aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-[inherit] opacity-35" style={fillStyle} />}
              <div className="relative z-10 min-w-0">
                {children}
              </div>
            </div>
          </div>
          {below}
        </div>
      </div>
    </div>
  );
}
