"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { ArrowUpRight, Loader2, Pencil, Send, X } from "lucide-react";
import { isAgentBot, type BotRecord } from "@/lib/useBots";
import { isOpsApprover } from "@/lib/botTags";
import { emojiizeText } from "@/lib/chatUtils";
import { bubbleStyle, type BotColorPalette } from "@/lib/botColorUtils";
import { LazyRichMarkdown } from "@/lib/LazyMarkdown";
import { HTML_CARD_OVERLAY_SELECTOR } from "@/lib/htmlCard/overlay";
import { BotPickerAvatar, botAvatarColorAlpha as hexAlpha } from "@/lib/bots/BotAvatar";
import { notify } from "@/lib/notifications/notify";
import { onArtifactPopupOpening } from "@/lib/openArtifactPopup";
import { placeBesideAnchor, type PlacementAnchor } from "@/lib/ui/placeBesideAnchor";
import { useObservedHeight } from "@/lib/ui/useObservedHeight";
import { tidyReferenceGap } from "@/app/(app)/(dashboard)/playground/artifactReply";
import ImagePreviewStrip from "../ImagePreviewStrip";
import { IMAGE_LIGHTBOX_SELECTOR } from "../ImageLightbox";
import { makeMessageId } from "../makeMessageId";
import { useChatStreamActions } from "../stream/chatStreamActions";
import { withdrawUnsentSend } from "../stream/privateAttachments";
import type { StreamMessage } from "../stream/streamTypes";
import { useChatStore } from "../useChatStore";
import { getChatDraft, useChatUiStore } from "../useChatUiStore";
import { useImageAttachments } from "../useImageAttachments";
import { QuickMessageAttachments, imagesBeforeUpload, uploadQuickImages } from "./quickReplyImages";
import { useQuickReplyMessages } from "./useQuickReplyMessages";

const POPUP_ASSISTANT_BUBBLE_DARKEN = 0.36;

/** True when a pointerdown should dismiss Quick reply: outside its panel, its
 * bot chips, and any full-screen html-card (TASK-1546) or picture it portaled to <body>. */
export function isQuickChatOutsidePointer(target: Node | null, panel: Node | null): boolean {
  if (!target) return false;
  if (panel?.contains(target)) return false;
  const el = target as Partial<Element>;
  if (typeof el.closest === "function") {
    if (el.closest("[data-bot-slug]")) return false;
    if (el.closest(HTML_CARD_OVERLAY_SELECTOR) || el.closest(IMAGE_LIGHTBOX_SELECTOR)) return false;
  }
  return true;
}


function darkenPopupBubbleStyle(style: CSSProperties): CSSProperties {
  const overlay = `linear-gradient(rgba(0,0,0,${POPUP_ASSISTANT_BUBBLE_DARKEN}), rgba(0,0,0,${POPUP_ASSISTANT_BUBBLE_DARKEN}))`;
  if (typeof style.background === "string") {
    return { ...style, background: `${overlay}, ${style.background}` };
  }
  if (typeof style.backgroundColor === "string") {
    const { backgroundColor, ...rest } = style;
    return { ...rest, background: `${overlay}, ${backgroundColor}` };
  }
  return style;
}


interface QuickBotChatProps {
  bot: BotRecord;
  palette: BotColorPalette;
  anchor: PlacementAnchor;
  selectedUser: string;
  onClose: () => void;
  onOpenFullChat: () => void;
  onOpenBotEditor: () => void;
  /** Text the box opens with, e.g. a Playground artifact reference (TASK-3493). */
  initialDraft?: string;
}

export function QuickBotChat({
  bot,
  palette,
  anchor,
  selectedUser,
  onClose,
  onOpenFullChat,
  onOpenBotEditor,
  initialDraft = "",
}: QuickBotChatProps) {
  const { startStream } = useChatStreamActions();
  const { transcriptMessages, liveMessageIds, latestStream, isStreaming, running, failed } = useQuickReplyMessages(bot.slug, selectedUser);
  // Its own slot, so a picture pasted here never shows in the main composer.
  const imageScope = `__quick-reply:${bot.slug}`;
  // A send that failed after this box closed left its text here.
  const [draft, setDraft] = useState(() => getChatDraft(imageScope) || initialDraft);
  const imageAttach = useImageAttachments(imageScope);
  const { clearImages } = imageAttach;
  const [uploading, setUploading] = useState(false);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    if (getChatDraft(imageScope)) useChatUiStore.getState().setDraft(imageScope, "");
    return () => {
      mountedRef.current = false;
      // Unsent pictures go with the unsent text.
      clearImages();
    };
  }, [imageScope, clearImages]);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const popupAssistantBubbleStyle = useMemo(
    () => darkenPopupBubbleStyle(bubbleStyle(palette, false)),
    [palette],
  );

  const width = Math.min(440, Math.max(320, window.innerWidth - 24));
  // Place by the panel's real height: the 540 guess overstates it (the
  // transcript caps at 380px) and on a short phone that rules out "below" and
  // clamps the panel over its card. The guess only covers the first layout.
  const panelHeight = useObservedHeight(panelRef) ?? 540;
  // Left of the rail as always; beside (or below/above) any other anchor so the
  // panel never covers the card it opened from (TASK-1540).
  const { left, top, originX, originY, side } = placeBesideAnchor(
    anchor,
    { width, height: panelHeight },
    { width: window.innerWidth, height: window.innerHeight },
  );
  const panelStyle = {
    left,
    top,
    width,
    transformOrigin: `${originX}px ${originY}px`,
    "--quick-chat-origin-y": `${originY}px`,
    "--quick-chat-bot": palette.hex,
    "--quick-chat-bot-soft": hexAlpha(palette.hex, 0.2),
  } as CSSProperties;

  useEffect(() => {
    const t = window.setTimeout(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      // A prefilled box puts the caret after the prefill, ready to type.
      el.setSelectionRange(el.value.length, el.value.length);
    }, 90);
    return () => window.clearTimeout(t);
  }, []);

  // Follow SSE-only text growth too: it changes the tail row's content
  // without adding rows or touching a local stream (Codex r1 on TASK-1742).
  const tailContent = transcriptMessages.at(-1)?.content;
  useEffect(() => {
    const el = transcriptRef.current;
    if (!el) return;
    const id = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(id);
  }, [transcriptMessages.length, latestStream?.content, tailContent]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (isQuickChatOutsidePointer(event.target as Node | null, panelRef.current)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // Escape closes an open full-screen card first, not the whole chat.
      if (event.key === "Escape" && !document.querySelector(HTML_CARD_OVERLAY_SELECTOR)) onClose();
    };
    const t = window.setTimeout(() => {
      document.addEventListener("pointerdown", onPointerDown, true);
      document.addEventListener("keydown", onKeyDown, true);
    }, 0);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose]);
  useEffect(() => onArtifactPopupOpening(onClose), [onClose]);

  const handleSubmit = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    const content = emojiizeText(tidyReferenceGap(draft.trim()));
    if ((!content && !imageAttach.hasImages) || isStreaming || uploading) return;
    if (!selectedUser) {
      setError("Waiting for user auth.");
      return;
    }

    setError(null);
    setDraft("");
    const images = imageAttach.takeImages();
    const timestamp = new Date().toISOString();
    let userMessage: StreamMessage = {
      id: makeMessageId(),
      role: "user",
      content,
      timestamp,
    };

    useChatStore.getState().upsertMessage(bot.slug, { ...userMessage, ...imagesBeforeUpload(images, bot) });
    if (images.length > 0) {
      setUploading(true);
      const { sent, failed } = await uploadQuickImages(images, bot, selectedUser)
        .catch(() => ({ sent: null, failed: images }));
      setUploading(false);
      imageAttach.putBack(failed);
      if (!sent) {
        // Nothing was sent: the bubble goes, its text and pictures return.
        withdrawUnsentSend(bot.slug, userMessage.id, false);
        if (mountedRef.current) {
          setDraft((typed) => [content, typed].filter((text) => text.trim()).join("\n\n"));
          setError("Couldn't upload the picture, so nothing was sent. Try again.");
        } else {
          useChatUiStore.getState().setDraft(imageScope, content);
          notify.error(`Couldn't upload the picture, so nothing was sent to ${bot.name || bot.slug}. It's waiting in Quick reply.`, { source: "Chat" });
        }
        return;
      }
      imageAttach.releaseImages(images.filter((img) => !failed.some((f) => f.id === img.id)));
      userMessage = { ...userMessage, ...sent };
      useChatStore.getState().upsertMessage(bot.slug, {
        ...userMessage, imageDataUrls: undefined, uploading: undefined,
      });
    }
    useChatStore.getState().setLastStreamUserMsgId(bot.slug, userMessage.id);
    useChatStore.getState().setActiveStreamMessageId(bot.slug, userMessage.id);

    try {
      await startStream({
        botId: bot.slug,
        userId: selectedUser,
        userMessage,
        isAgentBot: isAgentBot(bot),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to send.";
      setError(message);
    }
  };

  const statusLabel = !selectedUser
    ? "Auth"
    : running
      ? "Working"
      : latestStream?.status === "error" || failed
        ? "Error"
        : latestStream?.content
          ? "Done"
          : "Idle";

  return (
    <div
      ref={panelRef}
      className="quick-chat-popover fixed z-popup rounded-lg"
      style={panelStyle}
      role="dialog"
      aria-label={`Quick chat with ${bot.name || bot.slug}`}
    >
      {(side === "left" || side === "right") && (
        <span
          aria-hidden
          className={`quick-chat-popover-arrow absolute h-3 w-3 rotate-45 ${side === "left" ? "right-[-7px] border-r border-t" : "left-[-7px] border-b border-l"}`}
          style={{ top: `calc(var(--quick-chat-origin-y) - 6px)` }}
        />
      )}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 rounded-lg"
        style={{
          background:
            `radial-gradient(130% 90% at ${side === "right" ? 6 : 94}% ${Math.min(Math.max(originY, 0), panelHeight)}px, ${hexAlpha(palette.hex, 0.18)}, transparent 42%), ` +
            "linear-gradient(180deg, rgba(255,255,255,0.045), transparent 38%)",
        }}
      />
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-px"
        style={{ background: `linear-gradient(90deg, transparent, ${hexAlpha(palette.hex, 0.82)}, transparent)` }}
      />
      <div className="relative flex items-center gap-2.5 px-3 py-2.5">
        <BotPickerAvatar
          avatar={bot.avatar}
          avatarRender={bot.avatar_render}
          palette={palette}
          size="md"
          busy={running}
          failed={failed}
          showIdleStatus
          opsApprover={isOpsApprover(bot)}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-label font-semibold text-white/92">{bot.name || bot.slug}</div>
          <div
            className={`text-caption font-medium uppercase tracking-[0.12em] ${running ? "text-emerald-300/85" : "text-white/42"}`}
            role="status"
            aria-live="polite"
            data-quick-chat-status={statusLabel.toLowerCase()}
          >
            {statusLabel}
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenBotEditor}
          className="flex h-8 w-8 items-center justify-center rounded-md text-white/45 transition-colors hover:bg-white/10 hover:text-white/80"
          title="Edit bot"
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onOpenFullChat}
          className="flex h-8 w-8 items-center justify-center rounded-md text-white/45 transition-colors hover:bg-white/10 hover:text-white/80"
          title="Open full chat"
        >
          <ArrowUpRight className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="flex h-8 w-8 items-center justify-center rounded-md text-white/45 transition-colors hover:bg-white/10 hover:text-white/80"
          title="Close"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {(transcriptMessages.length > 0 || error || latestStream?.error) && (
        <div
          ref={transcriptRef}
          className="quick-chat-transcript relative mx-3 flex max-h-[min(58dvh,380px)] flex-col gap-2.5 overflow-y-auto rounded-md px-3 py-3 scrollbar-none"
        >
          {transcriptMessages.map((message) => {
            const isUser = message.role === "user";
            return (
              <div
                key={message.id || `${message.role}:${message.timestamp ?? ""}:${message.content}`}
                className={`flex ${isUser ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`quick-chat-message max-w-[90%] break-words rounded-lg px-3.5 py-2.5 ${
                    isUser
                      ? "whitespace-pre-wrap border border-cyan-200/22 bg-cyan-500/[0.18] text-cyan-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_8px_18px_rgba(2,6,23,0.16)]"
                      : "text-white"
                  }`}
                  style={isUser ? undefined : popupAssistantBubbleStyle}
                >
                  <QuickMessageAttachments message={message} />
                  {isUser ? (
                    message.content
                  ) : (
                    <LazyRichMarkdown content={message.content} htmlCards="compact" streaming={Boolean(message.id && liveMessageIds.has(message.id))} className="text-reading leading-6" />
                  )}
                </div>
              </div>
            );
          })}
          {(error || latestStream?.error) && (
            <div className="flex justify-start">
              <div className="quick-chat-message max-w-[90%] whitespace-pre-wrap rounded-lg border border-rose-300/20 bg-rose-400/12 px-3.5 py-2.5 text-rose-100">
                {error || latestStream?.error}
              </div>
            </div>
          )}
        </div>
      )}

      {imageAttach.hasImages && (
        <div className="relative px-1 pt-2">
          <ImagePreviewStrip images={imageAttach.images} onRemove={imageAttach.removeImage} />
        </div>
      )}
      <form onSubmit={handleSubmit} className="relative flex items-end gap-2 p-3">
        <textarea
          ref={textareaRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onPaste={imageAttach.handlePaste}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void handleSubmit();
            }
          }}
          rows={2}
          placeholder={`Message ${bot.name || bot.slug}...`}
          className="quick-chat-input min-h-16 flex-1 resize-none rounded-md px-3 py-2 text-reading leading-6 text-white outline-none transition-all duration-200 placeholder:text-white/48"
        />
        <button
          type="submit"
          disabled={(!draft.trim() && !imageAttach.hasImages) || isStreaming || uploading || !selectedUser}
          className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-md text-white shadow-lg transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-35"
          style={{
            background: `linear-gradient(135deg, ${palette.hex}, ${palette.accentColor})`,
            boxShadow: `0 10px 24px ${hexAlpha(palette.hex, 0.22)}`,
          }}
          title={!selectedUser ? "Waiting for user auth" : uploading ? "Uploading the picture" : isStreaming ? "Bot is streaming" : "Send"}
        >
          {isStreaming || uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </button>
      </form>
    </div>
  );
}
