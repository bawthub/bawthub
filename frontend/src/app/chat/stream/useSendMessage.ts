"use client";

/**
 * handleSend — the composer send path: optimistic user-message insert,
 * upload-first image flow (stream starts only after asset IDs come back),
 * single-turn resume-state reset for non-agent bots, and the startStream
 * delegation to the shared ChatStream context.
 *
 * Extracted verbatim from ChatUI.tsx (TASK-193 phase 7).  The returned
 * function is intentionally NOT memoized — the original was a plain function
 * recreated per render, and Composer receives it as a prop the same way.
 */
import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import { getChatDraft } from "../useChatUiStore";
import { giveBackRefusedSend, giveBackUnlessArrived, refusedBeforeRun, refuseNewChat, takeOutOfDraft } from "./sideSend";
import { laneKey, useSideChats, type ChatLane } from "../sideChat/sideChatStore";
import { notify } from "@/lib/notifications/notify";
import { emojiizeText } from "@/lib/chatUtils";
import { useChatStore, type MessageAttachment } from "../useChatStore";
import { makeMessageId } from "../makeMessageId";
import { queueActiveTurnMessage } from "./queueActiveTurnMessage";
import {
  AppStillDownError, HeldSenderChangedError, HeldSendUnconfirmedError, chatPostFailedBeforeAppReached, chatPostUnconfirmed, failedBeforeAppReached, holdSend,
  uploadHeldImages, uploadsFailedBeforeAppReached, type HeldSend,
} from "./appDownHold";
import { PRIVATE_TARGET, PrivateTargetError } from "@/lib/uploads";
import { BOTS_QUERY_KEY, fetchBots, type BotRecord } from "@/lib/useBots";
import { useQuery } from "@tanstack/react-query";
import { PRIVATE_UNSENT_NOTICE, buildInlineParts, heldImagesInline, inlineChips, inlineRefusalNotice, clearStreamPointers, withdrawUnsentSend, sendsInlineAttachments, type InlinePart } from "./privateAttachments";
import { beginSend } from "./optimisticReply";
import { restoreRefusedSteer, settleRefusedSteer, takeBackSteer } from "./gateNotice";
import { filesSentWith, keepWordsUnlessArrived, noteResentFiles, noteSentFiles } from "./unsentWords";
import type { SendMessageOptions } from "./sendOptions";
import { showHeldSend, upsertSendNotice, useResendRegistrations, type HeldRefusal } from "./useResendRegistrations";
import { sendLink, type SendLink } from "./sendJoin";
import { SteerRequestError } from "./steerRequest";
import { SelectedSessionUnavailableError, SendUnconfirmedError } from "./streamFailure";
import { gateRefusalNotice, refusalFromError } from "@/lib/systemGate";
import type { ChatStreamContextValue } from "./ChatStreamContext";
import type { DeliveryOutcome } from "./deliveryOutcome";
import { attachmentsBeforeUpload, uploadAttachmentsForSend, uploadResultToAttachment, type ImageAttachment, type useImageAttachments } from "../useImageAttachments";
import { maintenanceQueuedMessage } from "./maintenanceAck";
import { localSteerAnchor } from "./steerAnchor";
import { runSteerRefusal, type SteerCaps } from "./steerCaps";
import { resolvedAuthorOr, type MessageAuthor } from "../messageAuthor";
import { isBareNewConversationCommand, isNewConversationCommand, resolveSessionIdForSend } from "./newConversationCommand";
import { watchNewConversationStart } from "./deferredNewConversation";
import { acquireComposerSubmit, trackOutgoingSend } from "@/lib/composerSubmitGate";
import { routeTypedTextToCall } from "../../voiceCallControls";
import { askOutsideAi } from "../../nativeShell/outsideAi";
import { takeBackUnsure } from "./unsureCallText";
import { answerOpenQuestion } from "./answerOpenQuestion";
import { watchNewConversationSubmit, type NewConversationSubmit } from "./newConversationSubmit";

export interface UseSendMessageArgs {
  selectedBot: string;
  selectedUser: string;
  /** TASK-254: selected thread (session) id, or null for continuous. When
   * set, the turn carries session_id so llm-bawt persists to and assembles
   * context from that thread. */
  sessionId?: string | null;
  /** TASK-3888: "side" sends only to the open side chat named by `sessionId`,
   * from the side's own draft. A side send that can't go out comes back to
   * that draft; it is never held, queued, steered or sent to Main. */
  lane?: ChatLane;
  /** Leave the initiating pane's archived-thread binding before a /new send. */
  onNewConversation?: () => void;
  isAgentBot: boolean;
  /** Exactly one active server turn enables Claude mid-turn steering. */
  steerTurnId?: string | null;
  /** When true, an agent send checks the active run and steers it if that
   *  run's own caps allow; when false it never steers (continuous sends). */
  canSteer?: boolean;
  /** The bot's caps hint, used only when the active run reports no caps (TASK-1243). */
  steerFallbackCaps?: SteerCaps | null;
  /** When true AND the bot is an agent backend, llm-bawt prepends
   * chat.agent_user_prefix to every user message. No-op for non-agent bots
   * regardless of this flag (the backend gates on model type). */
  injectUserPrefix: boolean;
  /** When true, the request carries tts_mode so llm-bawt injects the voice-chat
   * dynamic prompt (chat.tts_output_instructions). Surfaced for non-agent bots. */
  ttsMode: boolean;
  isTouchDevice: boolean;
  /** Already-resolved presentation for the sending user, so the optimistic
   *  bubble paints its real identity color on the first frame instead of the
   *  canonical fallback. Omit and the fallback is used (correct, but flashes). */
  viewerAuthor?: MessageAuthor | null;
  /** Same, for the replying bot's placeholder. */
  botAuthor?: MessageAuthor | null;
  imageAttach: ReturnType<typeof useImageAttachments>;
  chatStream: ChatStreamContextValue;
  setInputValue: (value: string) => void;
  setIsLoading: Dispatch<SetStateAction<boolean>>;
  /** Chat-only: scroll-follow glue. Omit in hosts without a message list. */
  unlockAndFollow?: (options?: { force?: boolean; settle?: boolean }) => void;
  /** Chat-only: composer textarea for post-send desktop refocus. Optional. */
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  /** TASK-4198: this sends held messages for a chat that isn't open; called when one is refused. */
  onHeldRefused?: HeldRefusal;
}

/** A send-time notice answers no prompt, so it can't end a live turn's bubble
 * or hide its steers (TASK-1982). */
export function useSendMessage({
  selectedBot,
  selectedUser,
  sessionId,
  lane = "main",
  onNewConversation,
  isAgentBot,
  steerTurnId = null,
  canSteer = false,
  steerFallbackCaps = null,
  injectUserPrefix,
  ttsMode,
  isTouchDevice,
  viewerAuthor = null,
  botAuthor = null,
  imageAttach,
  chatStream,
  setInputValue,
  setIsLoading,
  unlockAndFollow,
  textareaRef, onHeldRefused,
}: UseSendMessageArgs) {
  const side = lane === "side";
  const draftKey = laneKey(selectedBot, lane, sessionId);
  // One lock for all of a bot's conversations but its side, as /new resets the bot.
  const submitKey = laneKey(selectedBot, lane);
  const targetBot = useQuery<BotRecord[]>({ queryKey: BOTS_QUERY_KEY, queryFn: fetchBots, enabled: false }).data?.find((b) => b.slug === selectedBot) ?? null; // cache only; unknown → inline
  const privateTarget = sendsInlineAttachments(targetBot);
  const pendingNewWatchers = useRef(new Set<() => void>());
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    const watchers = pendingNewWatchers.current;
    return () => {
      mountedRef.current = false;
      for (const stop of watchers) stop();
      watchers.clear();
    };
  }, []);

  // Composer sends hold the per-bot submit lock until the draft and images
  // are consumed (uploads done, stream dispatched or send abandoned), so a
  // double click/Enter on a laggy network can't post the same message twice.
  // Bare /new overrides share the lock, through the reset acknowledgement.
  const handleSend = async (
    overrideText?: string | null,
    options: SendMessageOptions = {},
  ): Promise<boolean | void> => {
    const typed = overrideText ?? getChatDraft(draftKey);
    // TASK-3888: /new starts Main over, so it is refused on Side and while the
    // side is still replying. The draft stays where it was typed.
    if (isNewConversationCommand(emojiizeText(typed.trim())) && refuseNewChat(selectedBot, side, !!options.held)) return false;
    if (side && !sessionId) {
      notify.warning("This side chat has ended. Your message is still in the message box.", { source: "chat", dedupeKey: `side-ended:${selectedBot}` });
      return false;
    }
    const newChat = isBareNewConversationCommand(typed);
    const locks = typeof overrideText !== "string" || newChat;
    const release = locks ? acquireComposerSubmit(submitKey) : () => {};
    if (!release) return false;
    // TASK-4766: before anything leaves the message box, so "Not now" leaves it as it was.
    if (!options.held && !(await askOutsideAi())) return release(), false;
    if (!locks) return sendNow(overrideText, options);
    const reset = newChat
      ? watchNewConversationSubmit({ botId: selectedBot, userId: selectedUser, release })
      : null;
    try {
      if (options.beforeSend) await options.beforeSend();
      if (reset && !reset.isActive()) return false;
      return await sendNow(overrideText, options, reset);
    } catch (error) {
      if (!reset) throw error;
      reset.fail(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      if (!reset || !reset.isDispatched()) {
        reset?.stop();
        release();
      }
    }
  };

  const sendNow = async (...args: [string | null | undefined, SendMessageOptions, (NewConversationSubmit | null)?]) => {
    const link = sendLink();
    let result: boolean | void = undefined;
    // Whatever stopped it, the next message no longer waits for it.
    try { result = await sendAs(link, ...args); } finally { if (!result) link.settle("failed"); }
    return result === false ? false : undefined;
  };

  /** True once a stream owns the send, which then answers `link`; false if it was refused before anything ran. */
  const sendAs = async (
    link: SendLink,
    overrideText: string | null | undefined,
    { resent, attachments: givenAttachments = resent?.attachments.filter((a) => !a.inline) ?? [], sendPastFreeze = false, held, onNotSent, confirm = false, afterTurn = false, steerPriority }: SendMessageOptions,
    reset: NewConversationSubmit | null = null,
  ): Promise<boolean | void> => {
    // TASK-3316: a held send only goes out from its own bot's chat. Checked
    // before any await, against the render this send runs in.
    if (held && (held.botId !== selectedBot || held.userId !== selectedUser)) throw new HeldSenderChangedError();
    // TASK-3316: a held send goes to the thread it was typed into, never the one shown now.
    const sendSessionId = held ? held.sessionId : (sessionId ?? null);
    let reusedAttachments = held ? [...held.attachments] : givenAttachments;
    // TASK-3360: a private bot's held images go inline, never to storage.
    let heldInlineParts: InlinePart[] = [];
    const holdInline = ({ parts, attachments }: ReturnType<typeof heldImagesInline>) => { heldInlineParts = parts; reusedAttachments = [...reusedAttachments, ...attachments]; };
    // TASK-5051: a private bot's were never stored, so they are read again.
    const inlineAgain = resent?.attachments.some((a) => a.inline) ? [...resent.sent?.images ?? []] : [];
    if (inlineAgain.length) holdInline(await buildInlineParts(inlineAgain, isAgentBot));
    if (held?.images.length && privateTarget) holdInline(heldImagesInline(held.images));
    else if (held?.images.length) {
      // Images held before upload go up now; still down means it waits again.
      try {
        const results = await uploadHeldImages(held);
        reusedAttachments = [...reusedAttachments, ...results.map(uploadResultToAttachment)];
      } catch (error) {
        // TASK-3360: the bot turned private since this tab's roster loaded.
        if (!(error instanceof PrivateTargetError)) {
          throw uploadsFailedBeforeAppReached([{ error: error instanceof Error ? error.message : String(error) }]) ? new AppStillDownError() : error;
        }
        holdInline(heldImagesInline(held.images));
      }
    }
    const usingOverride = typeof overrideText === "string";
    const rawText = usingOverride ? overrideText : getChatDraft(draftKey);
    // Override path (e.g. slash-command from menu) never sends composer images and
    // never clears the input. A retry may carry already-uploaded attachments instead.
    const willAttachImages = !usingOverride && imageAttach.hasImages;
    const reusesAttachments = usingOverride && reusedAttachments.length > 0;
    const hasAttachments = willAttachImages || reusesAttachments;
    if ((!rawText.trim() && !hasAttachments) || !selectedBot) return;
    if (!selectedUser) {
      console.error("[ChatUI] No user_id — auth may not have resolved yet. Check /api/chat/auth.");
      upsertSendNotice(selectedBot, `error-${Date.now()}`,
        "⚠️ No user ID is set. Your session may not have authenticated properly — try refreshing the page.");
      return false;
    }
    // TASK-3360: a private bot takes attachments only as context; refuse what can't be.
    const inlineToPrivate = privateTarget && willAttachImages;
    const refusal = inlineToPrivate ? inlineRefusalNotice(imageAttach.images, isAgentBot) : null;
    if (refusal) return void upsertSendNotice(selectedBot, `private-attach-${Date.now()}`, refusal);
    const normalizedInput = emojiizeText(rawText.trim());
    const startsNewConversation = isNewConversationCommand(normalizedInput);
    // Agent /new may queue behind another turn: do not leave this pane's
    // archived thread until the exact reset request actually starts. Non-agent
    // sends retain their existing immediate navigation behavior; a held one
    // already left when it was typed.
    if (startsNewConversation && !isAgentBot && !held) onNewConversation?.();

    // TASK-2428: during a call with this bot, typed text joins the call's
    // turn (one turn in flight, reply spoken once). The call's SSE turn
    // renders both messages in this chat.
    // A refused call turn returns its text to the composer, kept ahead of
    // anything typed since so neither is lost.
    const restoreDraft = (text: string) => {
      if (!text.trim()) return;
      const current = getChatDraft(draftKey);
      setInputValue(current.trim() ? `${text}\n\n${current}` : text);
    };
    if (
      !side && !held && !hasAttachments && !startsNewConversation
      && routeTypedTextToCall(selectedBot, normalizedInput, {
        sessionId, restore: restoreDraft, unsure: takeBackUnsure(selectedBot, draftKey, normalizedInput, restoreDraft),
      })
    ) {
      if (!usingOverride) setInputValue("");
      return;
    }

    // TASK-3251: a short reply naming an option of the bot's open question
    // ("yes", "two") answers the form, so a question heard aloud can be
    // answered by voice. Anything else is sent as an ordinary message.
    if (!side && !held && !hasAttachments && !startsNewConversation && await answerOpenQuestion(selectedBot, selectedUser, normalizedInput, chatStream, viewerAuthor)) {
      if (!usingOverride) setInputValue("");
      return;
    }

    // TASK-774: images ride the steer. They upload first (below), then the
    // steer carries their asset IDs; a run that can't take them falls back to
    // the next ordinary turn with the same uploads.
    let resolvedSteerTurnId = steerTurnId;
    // A held re-send keeps its id: the server drops a copy that got through.
    const localUserMessageId = held?.messageId ?? makeMessageId();
    if (startsNewConversation) {
      resolvedSteerTurnId = null;
    }
    const localTimestamp = held?.timestamp ?? new Date().toISOString();
    const unsentWords = { botId: selectedBot, messageId: localUserMessageId, box: laneKey(selectedBot, lane, sendSessionId), text: rawText, timestamp: localTimestamp };
    const userAuthor = resolvedAuthorOr("user", selectedUser, viewerAuthor);
    const assistantAuthor = resolvedAuthorOr("bot", selectedBot, botAuthor);

    // TASK-3749: this send owns the composer's attachments from here on. They
    // leave the composer in the same paint as the text and the bubble's
    // arrival, so the finished upload has nothing left to move. `giveBack`
    // returns them if the message is not sent.
    const taken = willAttachImages ? imageAttach.takeImages() : [];
    let posted = inlineAgain.length ? inlineAgain : taken; // less any whose upload failed: those are back in the box already
    // TASK-5049: letting go of them drops their saved copies, which a failure needs back.
    const release = (sent?: MessageAttachment[]) => { noteSentFiles(localUserMessageId, posted, sent); imageAttach.releaseImages(posted); };
    const earlier = resent?.sent ?? (held?.copies && { copies: held.copies, images: [] });
    if (earlier) noteResentFiles(localUserMessageId, earlier, reusedAttachments);
    const putPostedBack = () => { if (posted.length) imageAttach.putBack(posted, true); };
    if (willAttachImages && !taken.length && !normalizedInput) return;
    const currentImages = taken.filter((img) => img.kind === "image" && img.dataUrl)
      .map((img) => ({ dataUrl: img.dataUrl, filename: img.file.name, ...(img.original ? { original: img.original } : {}) }));
    const currentImageDataUrls = currentImages.map((img) => img.dataUrl);
    // TASK-3316: hold the send for the app's return, saved across a reload.
    // Images that never uploaded are kept as data and uploaded on the retry.
    const holdForApp = async (attachments: MessageAttachment[], unconfirmed = false) => {
      setIsLoading(false);
      if (!attachments.length && currentImages.length) release();
      const copies = filesSentWith(localUserMessageId)?.copies;
      const entry: HeldSend = {
        messageId: localUserMessageId, userId: selectedUser, botId: selectedBot, sessionId: sendSessionId,
        text: rawText, timestamp: localTimestamp, images: attachments.length ? [] : currentImages,
        attachments, heldAt: Date.now(), inflight: unconfirmed || undefined,
        ...(copies?.length ? { copies } : {}),
      };
      showHeldSend(entry);
      await holdSend(entry);
    };

    // A plain bot's new send takes over the live marker from an older turn.
    // Agent turns keep theirs; they resolve independently.
    if (!isAgentBot) {
      useChatStore.getState().setLastStreamUserMsgId(selectedBot, null);
    }

    if (!usingOverride) setInputValue("");
    setIsLoading(true);
    unlockAndFollow?.({ settle: true });

    // Scroll to bottom immediately when user sends a message. Keep desktop
    // focus for quick follow-up messages, but do NOT re-focus on touch devices
    // or iOS will reopen the soft keyboard right after the composer blurs.
    requestAnimationFrame(() => {
      unlockAndFollow?.({ settle: true });
      if (textareaRef?.current && !isTouchDevice) {
        textareaRef.current.focus();
      }
    });

    const pendingAttachments = inlineToPrivate ? inlineChips(taken, isAgentBot) : attachmentsBeforeUpload(taken);
    const optimisticMessage = {
      id: localUserMessageId,
      role: "user" as const,
      content: normalizedInput,
      author: userAuthor,
      timestamp: localTimestamp,
      imageDataUrls: !pendingAttachments && currentImageDataUrls.length > 0 ? currentImageDataUrls : undefined,
      attachments: reusesAttachments ? reusedAttachments : pendingAttachments,
      uploading: taken.length > 0 && !inlineToPrivate ? true : undefined,
    };
    const withAttachments = (attachments: MessageAttachment[]) => ({ ...optimisticMessage, imageDataUrls: undefined, uploading: undefined, attachments });
    // Upload-first: stream (or steer) only AFTER we have asset IDs back from
    // llm-bawt's MediaStore. If every upload fails the whole message goes back
    // to the composer for a retry; partial success is treated as good-enough
    // (failed thumbnails go back to the composer with their error chip).
    type Uploaded = { attachmentIds?: string[]; uploadedAttachments?: MessageAttachment[]; inlineParts?: InlinePart[] };
    let uploaded: Uploaded | null = null;
    const uploadAttachments = async (
      { showBubble = true }: { showBubble?: boolean } = {},
    ): Promise<Uploaded | null | "held"> => {
      if (reusesAttachments) {
        return {
          attachmentIds: reusedAttachments.filter((attachment) => !attachment.inline).map((attachment) => attachment.assetId),
          uploadedAttachments: reusedAttachments,
          ...(heldInlineParts.length ? { inlineParts: heldInlineParts } : {}),
        };
      }
      if (!taken.length) return {};
      // Nothing was sent: the bubble goes, its text and attachments return.
      const giveBack = (images: readonly ImageAttachment[]) => {
        setIsLoading(false);
        withdrawUnsentSend(selectedBot, localUserMessageId, !isAgentBot);
        restoreDraft(rawText);
        imageAttach.putBack(images);
        return null;
      };
      const sendInline = async () => {
        const { parts, attachments } = await buildInlineParts(taken, isAgentBot);
        release(attachments);
        // Always repainted: inline parts never steer, so nothing else would.
        useChatStore.getState().upsertMessage(selectedBot, maintenanceQueuedMessage(withAttachments(attachments)));
        return { attachmentIds: [], uploadedAttachments: attachments, inlineParts: parts };
      };
      try {
        if (inlineToPrivate) return await sendInline();
        const { results, failed } = await uploadAttachmentsForSend(taken, {
          source: "chat_upload", targetBot: selectedBot, sessionId: sendSessionId,
          // Hint the upload proxy with the client-known entity_id so assets
          // are owned by the selected user instead of `_anonymous`.
          entityId: selectedUser ?? undefined,
        });
        if (failed.some((img) => img.uploadError === PRIVATE_TARGET)) { // TASK-3360: bot is private now (stale roster)
          const notice = inlineRefusalNotice(taken, isAgentBot);
          if (!notice) return await sendInline();
          upsertSendNotice(selectedBot, `private-attach-${Date.now()}`, notice);
          return giveBack(taken);
        }
        if (results.length === 0) {
          const errors = failed.map((img) => ({ error: img.uploadError ?? "" }));
          console.error("[ChatUI] all image uploads failed:", errors);
          const onlyImages = taken.every((img) => img.kind === "image" && img.dataUrl);
          if (!side && onlyImages && uploadsFailedBeforeAppReached(errors)) { setIsLoading(false); return "held"; }
          return giveBack(failed);
        }
        if (failed.length > 0) {
          console.warn(`[ChatUI] sending with partial attachments: ${results.length}/${taken.length} uploaded`);
          imageAttach.putBack(failed);
        }
        posted = taken.filter((img) => !failed.some((f) => f.id === img.id));
        // MessageAttachment[] from upload results, so the bubble shows the
        // stable proxy URL instead of base64 (TASK-229 round-trip).
        const uploadedAttachments = results.map(uploadResultToAttachment);
        release(uploadedAttachments);
        if (showBubble) useChatStore.getState().upsertMessage(selectedBot, withAttachments(uploadedAttachments));
        return { attachmentIds: results.map((r) => r.assetId), uploadedAttachments };
      } catch (err) {
        console.error("[ChatUI] preparing attachments threw:", err);
        return giveBack(taken);
      }
    };

    // TASK-3888: mark the message before it paints, so it never shows as Main's.
    if (side) useSideChats.getState().recordLane(null, [localUserMessageId]);
    // TASK-3406: an image-only send steers too (its images are the steer).
    // Queued as a turn, it also fenced every later typed message behind it.
    // Send anyway is a new ordinary turn: llm-bawt admits it past the freeze.
    // A steer carries stored asset ids only, so inline attachments start a turn.
    // TASK-3718: a bot with a live turn is an agent even before the roster
    // loads (a send seconds after a page reload skipped the steer and fenced
    // every later message behind it). The lookup below is the authority.
    // TASK-4439: a bot the roster knows is no agent never steers. Two quick
    // sends leave two live turns, and the lookup refused the third.
    const mayHaveRun = isAgentBot || (!targetBot && (useChatStore.getState().activeTurnsByBot[selectedBot]?.length ?? 0) > 0);
    const maySteer = mayHaveRun && canSteer && !startsNewConversation && (normalizedInput || hasAttachments) && !sendPastFreeze && !afterTurn
      && !inlineToPrivate && !heldInlineParts.length;
    const canAnchor = !!maySteer && !runSteerRefusal(null, steerFallbackCaps, steerPriority, hasAttachments);
    // TASK-2067: paint before any upload or active-turn lookup, on every path.
    // TASK-4839: and in its place in the running reply, not above all of it.
    // TASK-4901: and as part of the message still waiting, if there is one.
    // Of the re-sent ones only an edited message may join another.
    const joinedTo = link.begin({
      botId: selectedBot, userId: selectedUser, messageId: localUserMessageId, thread: sendSessionId,
      joins: mayHaveRun && !side && !reset && !normalizedInput.startsWith("/") && !sendPastFreeze && !afterTurn && steerPriority !== "now"
        && !inlineToPrivate && !heldInlineParts.length && (!held || (!!onNotSent && !onHeldRefused)),
      attachments: reusesAttachments ? reusedAttachments.length : taken.length, steers: canAnchor,
    });
    const anchor = canAnchor ? localSteerAnchor(selectedBot, chatStream.streams, resolvedSteerTurnId) : null;
    useChatStore.getState().upsertMessage(selectedBot, { ...optimisticMessage, ...anchor, joinedTo });
    // Agent sends also show a visual reply placeholder until the lookup settles,
    // unless this composer already knows it is steering a running turn.
    const endPlaceholder = beginSend(selectedBot, localUserMessageId, isAgentBot && !resolvedSteerTurnId && !joinedTo);
    if (maySteer) {
      // The steer path anchors its own bubble, so uploads don't repaint it.
      if (hasAttachments) {
        const result = await uploadAttachments({ showBubble: false });
        if (result === "held") {
          endPlaceholder();
          await holdForApp([]);
          return;
        }
        uploaded = result;
        if (!uploaded) { endPlaceholder(); return; }
      }
      // bot turned private (stale roster): inline parts can't steer; nor can a send with neither text nor stored ids
      if (!uploaded?.inlineParts?.length && (normalizedInput || uploaded?.attachmentIds?.length)) {
      const steerMessage = { ...(uploaded?.uploadedAttachments ? withAttachments(uploaded.uploadedAttachments) : optimisticMessage), ...anchor };
      try {
        const join = await link.target();
        const steered = await queueActiveTurnMessage({
          botId: selectedBot, userId: selectedUser, message: steerMessage,
          streams: chatStream.streams, steerTurnId: resolvedSteerTurnId, fallbackCaps: steerFallbackCaps,
          attachmentIds: uploaded?.attachmentIds ?? [], painted: true, sessionId: sendSessionId, ...(steerPriority ? { priority: steerPriority } : {}),
          ...(join ? { join, onJoined: () => link.settle("joined") } : {}),
        });
        if (steered) { link.settle("own"); endPlaceholder(); setIsLoading(false); return; }
      } catch (error) {
        link.settle("failed");
        endPlaceholder();
        // A freeze or hold refused the steer: a plain state, not a ❌ (TASK-1233).
        // The steer never reached the transcript, so the text goes back in the composer.
        const refusal = refusalFromError(error);
        if (onNotSent && !failedBeforeAppReached(error)) {
          setIsLoading(false); withdrawUnsentSend(selectedBot, localUserMessageId, !isAgentBot);
          onNotSent(refusal ? gateRefusalNotice(refusal) : error instanceof Error ? error.message : String(error),
            !!refusal || (error instanceof SteerRequestError && error.outcome !== "uncertain"), error);
          return;
        }
        if (refusal) {
          if (settleRefusedSteer(selectedBot, localUserMessageId, normalizedInput, refusal, { box: draftKey, restoreDraft: !usingOverride })) putPostedBack();
          setIsLoading(false);
          return usingOverride ? false : undefined;
        }
        // TASK-3257: the app is restarting and nothing was delivered. Keep the
        // bubble, say it waits, and send it in order when the app is back.
        if (failedBeforeAppReached(error)) {
          setIsLoading(false);
          // The queue keeps the original entry, and its first sender, at the head.
          if (held) throw new AppStillDownError();
          await holdForApp(uploaded?.uploadedAttachments ?? []);
          return;
        }
        // Only a definite pre-delivery rejection restores a retryable draft.
        // An uncertain acknowledgement may already have delivered: never resend.
        const definite = error instanceof SteerRequestError && error.outcome !== "uncertain";
        const retainedUnsentText = definite && !usingOverride ? takeBackSteer(selectedBot, localUserMessageId, draftKey, rawText) : "";
        if (!definite || retainedUnsentText || held) void keepWordsUnlessArrived(unsentWords, selectedUser);
        else putPostedBack();
        upsertSendNotice(selectedBot, `error-steer-${localUserMessageId}`,
          `❌ ${error instanceof Error ? error.message : String(error)}${retainedUnsentText}`);
        setIsLoading(false);
        return usingOverride && definite ? false : undefined;
      }
      }
    }

    // Ensure SSE events arriving before the useEffect can resolve the correct
    // messageId instead of falling back to turn_id (prevents duplicates).
    // Agent admission/turn_start owns this pointer. A queued cross-session
    // request must not steal the still-running original turn's event routing.
    if (!isAgentBot) useChatStore.getState().setLastStreamUserMsgId(selectedBot, localUserMessageId);

    if (!uploaded) {
      const result = await uploadAttachments();
      if (result === "held") {
        endPlaceholder();
        useChatStore.getState().setLastStreamUserMsgId(selectedBot, null);
        await holdForApp([]);
        return;
      }
      uploaded = result;
    }
    if (!uploaded) { endPlaceholder(); return; }
    const { attachmentIds, uploadedAttachments, inlineParts } = uploaded;

    const join = joinedTo ? await link.target() : undefined;

    // Install before HTTP dispatch: turn_start can arrive before the first
    // body chunk. The watcher matches this exact user/bot/message and waits
    // through a durable queued ACK for its eventual fallback turn.
    const stopWatchingNew = startsNewConversation && isAgentBot && onNewConversation && mountedRef.current
      ? watchNewConversationStart({
          botId: selectedBot, userId: selectedUser,
          userMessageId: localUserMessageId, onStart: onNewConversation,
          onStop: () => { if (stopWatchingNew) pendingNewWatchers.current.delete(stopWatchingNew); },
        })
      : null;
    if (stopWatchingNew) pendingNewWatchers.current.add(stopWatchingNew);

    // Delegate streaming to the persistent context
    reset?.bind(localUserMessageId);
    // A held non-agent re-send waits for its reply to finish: the next send
    // would abort this one's stream.
    let streamEnded: () => void = () => {};
    const ended = new Promise<void>((resolve) => { streamEnded = resolve; });
    const withdraw = () => {
      chatStream.clearStream(selectedBot, localUserMessageId);
      withdrawUnsentSend(selectedBot, localUserMessageId, !isAgentBot);
    };
    const putBack = () => { restoreDraft(rawText); putPostedBack(); };
    const takeOut = () => { for (const { id } of posted) imageAttach.removeImage(id); return takeOutOfDraft(draftKey, rawText); };
    const returnToBox = () => { withdraw(); putBack(); };
    const giveBackSide = (error: unknown) => side && giveBackRefusedSend(selectedBot, sendSessionId, error, returnToBox);
    let delivered: (outcome: DeliveryOutcome) => void = () => {}, gaveBack = false, refused = false;
    const delivery = new Promise<DeliveryOutcome>((resolve) => { delivered = resolve; });
    const giveBackHeld = (error: unknown) => {
      if (!onNotSent || chatPostFailedBeforeAppReached(error)) return false;
      gaveBack = true; withdraw(); setIsLoading(false);
      onNotSent(error instanceof Error ? error.message : String(error), refusedBeforeRun(error), error);
      return true;
    };
    // TASK-3316: hold it instead of showing the failure. An unconfirmed one is
    // looked up before it goes again. A bare /new has no words to keep.
    const holds = (error: unknown) => !reset && (chatPostUnconfirmed(error) || chatPostFailedBeforeAppReached(error));
    const started = chatStream.startStream({
      botId: selectedBot,
      userId: selectedUser,
      userMessage: {
        id: localUserMessageId,
        role: "user",
        content: normalizedInput,
        author: userAuthor,
        timestamp: localTimestamp,
        imageDataUrls: uploadedAttachments ? undefined : (currentImageDataUrls.length > 0 ? currentImageDataUrls : undefined),
        attachmentIds,
        attachments: uploadedAttachments,
        ...(inlineParts?.length ? { inlineParts } : {}),
      },
      assistantAuthor,
      injectUserPrefix,
      ttsMode,
      isAgentBot,
      sessionId: resolveSessionIdForSend(normalizedInput, sendSessionId),
      ...(side ? { lane } : {}), ...(sendPastFreeze ? { sendPastFreeze } : {}),
      ...(afterTurn ? { afterTurn } : {}), ...(onHeldRefused || confirm ? { refuseOnGate: true } : {}),
      ...(join ? { join } : {}),
      onDelivery: (outcome) => {
        link.settle(!outcome.ok ? "failed" : outcome.joined ? "joined" : "own");
        delivered(outcome); if (!onNotSent) reset?.onDelivery?.(outcome);
      },
      onStreamEnd: (outcome) => { streamEnded(); reset?.onDelivery?.(outcome); },
      onRefused: (error) => { if (!giveBackSide(error) && !giveBackHeld(error)) refused = refusedBeforeRun(error); }, holds,
    }).catch(async (error: unknown) => {
      link.settle("failed");
      if (giveBackSide(error) || giveBackHeld(error)) return;
      if (holds(error)) {
        stopWatchingNew?.();
        // Settle only this send's loading and stream pointers; startStream dropped its slot.
        setIsLoading(false);
        clearStreamPointers(selectedBot, localUserMessageId);
        if (held) throw chatPostUnconfirmed(error) ? new HeldSendUnconfirmedError() : new AppStillDownError();
        // TASK-4239: a side send or a private attachment can't be held: back in the box unless it arrived.
        if ((side || inlineParts?.length) && chatPostUnconfirmed(error)) {
          return giveBackUnlessArrived({ messageId: localUserMessageId, botId: selectedBot, userId: selectedUser }, { submitKey, putBack, takeOut, withdraw });
        }
        if (inlineParts?.length) {
          // Private attachments are never saved, so they can't be held: hand them back.
          returnToBox();
          upsertSendNotice(selectedBot, `private-unsent-${localUserMessageId}`, PRIVATE_UNSENT_NOTICE);
          return;
        }
        return holdForApp(uploadedAttachments ?? [], chatPostUnconfirmed(error));
      }
      refused = refusedBeforeRun(error);
      reset?.fail(error instanceof Error ? error.message : String(error));
      stopWatchingNew?.();
      // Only a typed pre-admission refusal can put a retryable draft back.
      if (sessionId && !usingOverride && error instanceof SelectedSessionUnavailableError &&
          restoreRefusedSteer(draftKey, rawText)) {
        putPostedBack();
        useChatStore.getState().removeMessage(selectedBot, localUserMessageId);
      } else if (!reset && !(confirm && refused) && !refusalFromError(error)) void keepWordsUnlessArrived(unsentWords, selectedUser);
      // The shared stream context records the visible error state.
    });
    trackOutgoingSend(started);
    // startStream registered its stream synchronously; it owns the placeholder now.
    endPlaceholder();
    // A held re-send finishes when the app accepted it (or still refuses).
    if (held) {
      await started;
      const outcome = onNotSent && await delivery;
      if (outcome && !outcome.ok && !gaveBack) giveBackHeld(new SendUnconfirmedError(outcome.error)); // accepted, then lost
      if ((!onNotSent || onHeldRefused) && !isAgentBot && !gaveBack) await ended;
    }
    if (confirm) { await started; await Promise.race([delivery, ended]); if (refused) return false; }
    return true;
  };

  useResendRegistrations(selectedBot, selectedUser, side, handleSend, onHeldRefused);

  return handleSend;
}
