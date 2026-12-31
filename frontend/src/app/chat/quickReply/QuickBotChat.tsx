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
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { onArtifactPopupOpening } from "@/lib/openArtifactPopup";
import { PopupShell } from "@/lib/ui/PopupShell";
import { placeBesideAnchor, type PlacementAnchor } from "@/lib/ui/placeBesideAnchor";
import { observeHeight, useObservedHeight } from "@/lib/ui/useObservedHeight";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { draftWithReference, tidyReferenceGap } from "@/app/(app)/(dashboard)/playground/artifactReply";
import ImagePreviewStrip from "../ImagePreviewStrip";
import { IMAGE_LIGHTBOX_SELECTOR } from "../ImageLightbox";
import { makeMessageId } from "../makeMessageId";
import { canonicalMessageAuthor } from "../messageAuthor";
import { useChatStreamActions } from "../stream/chatStreamActions";
import { chatPostFailedBeforeAppReached, chatPostUnconfirmed, holdSend, type HeldSend } from "../stream/appDownHold";
import { isNewConversationCommand } from "../stream/newConversationCommand";
import { clearStreamPointers, withdrawUnsentSend } from "../stream/privateAttachments";
import { giveBackRefusedSend, giveBackUnlessArrived, takeOutOfDraft } from "../stream/sideSend";
import type { StreamMessage } from "../stream/streamTypes";
import { useComposerSubmitPending } from "../stream/useComposerSubmitPending";
import { showHeldSend } from "../stream/useResendRegistrations";
import { useRunningTurnsKnown } from "@/lib/runningTurnsKnown";
import { useChatStore } from "../useChatStore";
import { getChatDraft, useChatDraft } from "../useChatUiStore";
import { useImageAttachments } from "../useImageAttachments";
import { useTextareaFallbackResize } from "../useTextareaFallbackResize";
import { QuickMessageAttachments, imagesBeforeUpload, uploadQuickImages } from "./quickReplyImages";
import { useQuickReplyMessages } from "./useQuickReplyMessages";

const POPUP_ASSISTANT_BUBBLE_DARKEN = 0.36;

/** A phone, upright or sideways: Quick reply takes the whole screen. The device
 *  sizes don't change when a keyboard opens, so typing never switches layouts. */
const PHONE_QUERY = "(max-width: 639px), (max-device-width: 500px), (max-device-height: 500px)";

/** Sideways with the keyboard up there is hardly any height: the messages get the padding's share. */
const SHORT_SCREEN_TIGHT = "[@container(max-height:260px)]:py-1";

/** How close to the newest message still counts as reading it. */
const FOLLOW_SLACK_PX = 48;

/** How long after a touch, wheel or key up the list it may still be moving because of it (a flick coasts). */
const READER_SCROLL_MS = 1500;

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
  const { startStream, clearStream } = useChatStreamActions();
  const { transcriptMessages, liveMessageIds, latestStream, isStreaming, running, failed } = useQuickReplyMessages(bot.slug, selectedUser);
  // Its own slot, apart from the main composer's: unsent text and pictures
  // wait here for the next time this bot's quick reply opens.
  const draftScope = `__quick-reply:${bot.slug}`;
  const [savedDraft, saveDraft] = useChatDraft(draftScope);
  // The prefill belongs to what this was opened from, so until the user edits
  // it, it is only shown over the saved text, never saved with it.
  const [prefilled, setPrefilled] = useState(true);
  const draft = prefilled ? draftWithReference(savedDraft, initialDraft) : savedDraft;
  /** The user edited the box down to the bare prefill. A message put back in
   * the box can read the same, and that one is kept. */
  const editedToPrefill = useRef(false);
  const setDraft = (text: string) => {
    const untouched = text === initialDraft;
    editedToPrefill.current = text.trim() === initialDraft.trim();
    setPrefilled(untouched);
    saveDraft(untouched ? "" : text);
  };
  const imageAttach = useImageAttachments(draftScope);
  /** A failed send is back in the box while the server is asked whether it arrived. */
  const checking = useComposerSubmitPending(draftScope);
  const [uploading, setUploading] = useState(false);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Only the prefill is left, bar its line break: nothing worth keeping.
      if (editedToPrefill.current && getChatDraft(draftScope).trim() === initialDraft.trim()) saveDraft("");
    };
  }, [draftScope, initialDraft, saveDraft]);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  /** Off while the reader has scrolled up, so nothing pulls them back down. */
  const following = useRef(true);
  const lastTop = useRef(0);
  const readerScrollUntil = useRef(0);
  const lastTouchY = useRef(0);
  /** `up` is how far the reader is moving up the list; moving down it cancels that. */
  const noteReaderScroll = (up: number) => {
    if (up !== 0) readerScrollUntil.current = up > 0 ? Date.now() + READER_SCROLL_MS : 0;
  };
  const phone = useMediaQuery(PHONE_QUERY);
  const resizeTextarea = useTextareaFallbackResize(textareaRef);
  useEffect(() => resizeTextarea(), [draft, phone, resizeTextarea]);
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
  const colors = {
    "--quick-chat-bot": palette.hex,
    "--quick-chat-bot-soft": hexAlpha(palette.hex, 0.2),
  } as CSSProperties;
  const panelStyle = {
    ...colors,
    left,
    top,
    width,
    transformOrigin: `${originX}px ${originY}px`,
    "--quick-chat-origin-y": `${originY}px`,
  } as CSSProperties;

  useEffect(() => {
    const t = window.setTimeout(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      // A prefilled box puts the caret after the prefill, ready to type.
      el.setSelectionRange(el.value.length, el.value.length);
    }, 90);
    return () => window.clearTimeout(t);
  }, []);

  // A failed send becomes a row of its own once the server confirms it never ran.
  const streamError = transcriptMessages.some((m) => m.id === `error-${latestStream?.userMessageId}`)
    ? null : latestStream?.error;
  // The newest message stays in view as replies grow, the box grows or the
  // keyboard opens: all of them resize the list or what is in it.
  const hasTranscript = phone || transcriptMessages.length > 0 || !!error || !!streamError;
  useEffect(() => {
    const list = transcriptRef.current;
    const messages = messagesRef.current;
    if (!list || !messages) return;
    const follow = () => { if (following.current) list.scrollTop = list.scrollHeight; };
    const stops = [observeHeight(list, follow), observeHeight(messages, follow)];
    // A one-line reply is as tall as the waiting row it replaces: nothing resizes,
    // but iOS still moves the list up during the swap.
    const swapped = new MutationObserver(follow);
    swapped.observe(messages, { childList: true, characterData: true, subtree: true });
    return () => { stops.forEach((stop) => stop()); swapped.disconnect(); };
  }, [hasTranscript, phone]);
  const showNewest = () => {
    following.current = true;
    readerScrollUntil.current = 0;
    const list = transcriptRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  };

  useEffect(() => {
    if (phone) return; // full screen: there is no outside to press
    const onPointerDown = (event: PointerEvent) => {
      if (isQuickChatOutsidePointer(event.target as Node | null, panelRef.current)) onClose();
    };
    const t = window.setTimeout(() => document.addEventListener("pointerdown", onPointerDown, true), 0);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [onClose, phone]);
  useBackClosesViewer(); // never asks: unsent text and pictures wait in the draft
  useEffect(() => onArtifactPopupOpening(onClose), [onClose]);

  const handleSubmit = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    const content = emojiizeText(tidyReferenceGap(draft.trim()));
    if ((!content && !imageAttach.hasImages) || isStreaming || uploading || checking) return;
    if (!selectedUser) {
      setError("Waiting for user auth.");
      return;
    }

    setError(null);
    setDraft("");
    showNewest();
    const images = imageAttach.takeImages();
    let posted = images;
    const timestamp = new Date().toISOString();
    let userMessage: StreamMessage = {
      id: makeMessageId(),
      role: "user",
      content,
      timestamp,
      // The bot's full chat shows this same row, with its sender (TASK-4329).
      author: canonicalMessageAuthor("user", selectedUser),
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
        saveDraft([content, getChatDraft(draftScope)].filter((text) => text.trim()).join("\n\n"));
        if (mountedRef.current) {
          setError("Couldn't upload the picture, so nothing was sent. Try again.");
        } else {
          notify.error(`Couldn't upload the picture, so nothing was sent to ${bot.name || bot.slug}. It's waiting in Quick reply.`, { source: "Chat" });
        }
        return;
      }
      posted = images.filter((img) => !failed.some((f) => f.id === img.id));
      imageAttach.releaseImages(posted);
      userMessage = { ...userMessage, ...sent };
      useChatStore.getState().upsertMessage(bot.slug, {
        ...userMessage, imageDataUrls: undefined, uploading: undefined,
      });
    }
    useChatStore.getState().setLastStreamUserMsgId(bot.slug, userMessage.id);
    useChatStore.getState().setActiveStreamMessageId(bot.slug, userMessage.id);

    const boxName = `${bot.name || bot.slug}'s Quick reply`;
    const putBack = () => {
      saveDraft([content, getChatDraft(draftScope)].filter((text) => text.trim()).join("\n\n"));
      imageAttach.putBack(posted, true);
    };
    const withdraw = () => withdrawUnsentSend(bot.slug, userMessage.id, false);
    const giveBackRefused = (failure: unknown) => giveBackRefusedSend(bot.slug, null, failure, () => {
      clearStream(bot.slug, userMessage.id);
      clearStreamPointers(bot.slug, userMessage.id);
      withdraw();
      putBack();
    }, boxName);
    await startStream({
      botId: bot.slug,
      userId: selectedUser,
      userMessage,
      isAgentBot: isAgentBot(bot),
      holds: () => true, // every failed send is settled below
      refuseOnGate: true,
      onRefused: giveBackRefused,
    }).catch(async (failure: unknown) => {
      const message = { messageId: userMessage.id, botId: bot.slug, userId: selectedUser };
      clearStreamPointers(bot.slug, userMessage.id);
      const unreached = chatPostUnconfirmed(failure) || chatPostFailedBeforeAppReached(failure);
      // A private bot's pictures are never saved, so they can't wait.
      if (!unreached || isNewConversationCommand(content) || userMessage.inlineParts?.length) {
        // TASK-4450: back in the box, which keeps it once this closes. Never sent
        // again by itself: the server may have taken it before it failed.
        if (giveBackRefused(failure)) return;
        await giveBackUnlessArrived(message, {
          submitKey: draftScope, boxName, putBack, withdraw,
          reason: chatPostUnconfirmed(failure) ? undefined
            : `The server had a problem (${failure instanceof Error ? failure.message : String(failure)}).`,
          takeOut: () => { for (const { id } of posted) imageAttach.removeImage(id); return takeOutOfDraft(draftScope, content); },
        });
        return;
      }
      // TASK-4439: a send that couldn't reach the server waits and goes out by
      // itself, as in the full chat. HeldSendHost sends it, even after this closes.
      const entry: HeldSend = {
        ...message, sessionId: null, text: content, timestamp, images: [], attachments: userMessage.attachments ?? [],
        heldAt: Date.now(), inflight: chatPostUnconfirmed(failure) || undefined,
      };
      showHeldSend(entry);
      await holdSend(entry);
    });
  };

  const runningTurnsKnown = useRunningTurnsKnown((s) => s.known);
  const statusLabel = !selectedUser
    ? "Auth"
    : running
      ? "Working"
      : latestStream?.status === "error" || failed
        ? "Error"
        : latestStream?.content
          ? "Done"
          : runningTurnsKnown ? "Idle" : "Checking…";

  const label = `Quick chat with ${bot.name || bot.slug}`;
  const content = (
    <>
      <div className={`relative flex shrink-0 items-center gap-2.5 px-3 py-2.5 ${SHORT_SCREEN_TIGHT}`}>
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
          className="touch-hit flex h-8 w-8 items-center justify-center rounded-md text-white/45 transition-colors hover:bg-white/10 hover:text-white/80"
          title="Edit bot"
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onOpenFullChat}
          className="touch-hit flex h-8 w-8 items-center justify-center rounded-md text-white/45 transition-colors hover:bg-white/10 hover:text-white/80"
          title="Open full chat"
        >
          <ArrowUpRight className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="touch-hit flex h-8 w-8 items-center justify-center rounded-md text-white/45 transition-colors hover:bg-white/10 hover:text-white/80"
          title="Close"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {hasTranscript && (
        <div
          ref={transcriptRef}
          onScroll={(event) => {
            const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
            // The browser also moves the list as it resizes (keyboard, growing box, a reply
            // replacing the waiting row); only the reader moving it up is leaving.
            if (scrollHeight - scrollTop - clientHeight <= FOLLOW_SLACK_PX) following.current = true;
            else if (scrollTop < lastTop.current && Date.now() < readerScrollUntil.current) following.current = false;
            lastTop.current = scrollTop;
          }}
          onTouchStart={(event) => { lastTouchY.current = event.touches[0].clientY; }}
          onTouchMove={(event) => {
            const y = event.touches[0].clientY;
            noteReaderScroll(y - lastTouchY.current);
            lastTouchY.current = y;
          }}
          onWheel={(event) => noteReaderScroll(-event.deltaY)}
          onKeyDown={(event) => {
            const up = ["ArrowUp", "PageUp", "Home"].includes(event.key) || (event.key === " " && event.shiftKey);
            noteReaderScroll(up ? 1 : -1);
          }}
          className={`quick-chat-transcript relative mx-3 flex min-h-0 flex-col overflow-y-auto overscroll-contain rounded-md px-3 py-3 scrollbar-none ${SHORT_SCREEN_TIGHT} ${phone ? "flex-1" : "max-h-[min(58dvh,380px)]"}`}
        >
          <div ref={messagesRef} className="mt-auto flex shrink-0 flex-col gap-2.5">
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
          {(error || streamError) && (
            <div className="flex justify-start">
              <div className="quick-chat-message max-w-[90%] whitespace-pre-wrap rounded-lg border border-rose-300/20 bg-rose-400/12 px-3.5 py-2.5 text-rose-100">
                {error || streamError}
              </div>
            </div>
          )}
          </div>
        </div>
      )}

      {/* Pictures sit above the box, or beside it where there is no height for both. */}
      <div className="flex shrink-0 flex-col [@container(max-height:260px)]:flex-row [@container(max-height:260px)]:items-end">
      {imageAttach.hasImages && (
        <div className="relative shrink-0 px-1 pt-2 [@container(max-height:260px)]:max-w-[40%] [@container(max-height:260px)]:pt-0">
          <ImagePreviewStrip images={imageAttach.images} onRemove={imageAttach.removeImage} />
        </div>
      )}
      <form onSubmit={handleSubmit} className={`relative flex shrink-0 items-end gap-2 p-3 [@container(max-height:260px)]:min-w-0 [@container(max-height:260px)]:flex-1 ${SHORT_SCREEN_TIGHT}`}>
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
          rows={phone ? 1 : 2}
          placeholder={`Message ${bot.name || bot.slug}...`}
          style={{ maxHeight: "calc(var(--popup-visible-height, 100dvh) * 0.4)" }}
          className={`quick-chat-input ${phone ? "min-h-11" : "min-h-16"} min-w-0 flex-1 resize-none overflow-y-auto rounded-md [field-sizing:content] px-3 py-2 text-reading leading-6 text-white outline-none transition-[border-color,background,box-shadow] duration-200 placeholder:text-white/48`}
        />
        <button
          type="submit"
          disabled={(!draft.trim() && !imageAttach.hasImages) || isStreaming || uploading || checking || !selectedUser}
          className="touch-hit flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-md text-white shadow-lg transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-35"
          style={{
            background: `linear-gradient(135deg, ${palette.hex}, ${palette.accentColor})`,
            boxShadow: `0 10px 24px ${hexAlpha(palette.hex, 0.22)}`,
          }}
          title={!selectedUser ? "Waiting for user auth" : uploading ? "Uploading the picture" : checking ? "Checking whether your message was sent" : isStreaming ? "Bot is streaming" : "Send"}
        >
          {isStreaming || uploading || checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </button>
      </form>
      </div>
    </>
  );

  // One tree for both sizes, so folding a phone keeps the box and its keyboard.
  // The full-screen backdrop covers everything, so nothing behind shows round the keyboard.
  return (
    <PopupShell
      label={label}
      onClose={onClose}
      inPlace
      presentation="fullscreen"
      keyboardViewport
      overlayClassName="before:fixed before:inset-0 before:-z-10 before:bg-slate-950"
      dataAttribute="quick-reply"
      panelRef={panelRef}
      floating={phone ? undefined : { className: "quick-chat-popover fixed z-popup flex max-h-[calc(100dvh-24px)] flex-col rounded-lg", style: panelStyle }}
    >
      {!phone && <>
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
      </>}
      <div className={phone ? "flex min-h-0 flex-1 flex-col [container-type:size]" : "contents"} style={colors}>{content}</div>
    </PopupShell>
  );
}
