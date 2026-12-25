"use client";

/**
 * MessageList — the heavy render path of the chat UI.
 *
 * Extracted from `ChatUI.tsx` (TASK-232).  This file owns:
 *   - the messages.map() wrapper + scroll container
 *   - the "Load older messages" pager
 *   - the MessageItem memo (the per-bubble render path)
 *   - timestamp / collapse-measurement helpers
 *
 * `messageTimestampToEpochSeconds` is exported so the rest of ChatUI
 * (pagination, history reconciliation, scope changes) can keep using it
 * without re-importing a third copy.
 *
 * The split gives webpack a tight HMR boundary: keystrokes in the
 * composer only invalidate `Composer.tsx`; render-path tweaks only
 * invalidate `MessageList.tsx`; ChatUI.tsx only recompiles on
 * orchestration changes.
 */

import React, { useEffect, useLayoutEffect, useRef, useCallback, useMemo } from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { completionRows } from "./viewport/completionRows";
import { rowLanding } from "./viewport/rowLanding";
import { configureChatVirtualizer } from "./viewport/configureChatVirtualizer";
import { useSameFrameRowResize } from "./viewport/sameFrameRowResize";
import { useHeardReplies, wholeReply } from "./heard/heardReply";
import { NATURAL_CONTENT_STYLE } from "./viewport/contentFloor";
import { turnScrollKeys, type TurnScrollKey } from "./viewport/turnScrollKeys";
import { Bot, RefreshCw } from "lucide-react";
import ErrorState from "@/app/(app)/(dashboard)/tools/_components/ErrorState";
import RetryButton from "@/app/(app)/(dashboard)/tasks/_components/RetryButton";
import { AssistantTurn } from "./AssistantTurn";
import CredentialErrorCard, { detectCredentialError, credentialErrorProvider } from "./CredentialErrorCard";
import ModelFailureCard from "./ModelFailureCard";
import { detectModelFailure } from "./modelFailure";
import { AssistantFooter } from "./AssistantFooter";
import { ResponseAudioPlayer } from "./responseAudio/ResponseAudioPlayer";
import { useLatestSpokenId } from "./responseAudio/latestSpoken";
import { hasInterleaving, turnToolCalls } from "./interleave";
import { isAskUserQuestionCall } from "./toolIdentity";
import type { ToolActivityCall } from "./activity/agentActivity";
import type { BotColorMap } from "./botColors";
import AgentActivityRow from "./AgentActivityRow";
import ChatWidthHandle from "./ChatWidthHandle";
import InlineQuestion from "./InlineQuestion";
import { InFlightBubble } from "./InFlightBubble";
import { ManualSpeakProvider } from "./useManualSpeak";
import { ToolCardExpansionMemory } from "./ToolCardExpansionMemory";
import { DeferredToolCards } from "./deferredToolCards";
import { useChatStore, type Message, type MessageAttachment } from "./useChatStore";
import { startingQueuedMessageIds, useStartingOrdinaryTurns } from "./turns/startingQueuedTurns";
import { useOrdinaryQueuedDeliveries } from "./turns/ordinaryQueuedDeliveries";
import { splitHeldSends } from "./turns/heldRowsLast";
import { getMessageStreamState, useStreamPhases, type MessageStreamState } from "./useMessageStreamState";
import { formatMessageTimestamp } from "./chatTimestamps";
import type { useChatStream } from "./stream/ChatStreamContext";
import { usePromptJump } from "./viewport/usePromptJump";
import type { PromptJumpRequest } from "./viewport/usePromptNavigation";
import type { TurnInterrupt } from "./interruptTimeline";
import { UserMessage } from "./UserMessage";
import { isHiddenPrompt } from "./hiddenPrompt";
import { SessionDivider } from "./threads/SessionDivider";
import { sessionDividers } from "./threads/sessionDividers";
import { liveMessageSession, useMessageSessions } from "./threads/messageSessions";
import { useSideTimeline } from "./sideChat/useSideTimeline";
import { SideChatRow } from "./sideChat/SideChatRow";
import { DreamLine } from "./dreams/DreamLine";
import { placeDreams, useDreams } from "./dreams/dreams";
import { SideRowContext } from "./sideChat/sideChatContext";
import { useInterruptTimeline } from "./useInterruptTimeline";
// TASK-705: link a specific user turn to a task via the shared modal store.
import { useLinkTaskModalStore } from "@/app/tasks/link/useLinkTaskModalStore";
import { isCanonicalUuid } from "./taskBinding/canonicalIds";
import {
  isMessageAuthorOutgoing,
  isMessageAuthorSelf,
  chatAuthorPresentation,
  type ChatAuthorPresentationState,
  type MessageAuthor,
} from "./messageAuthor";
import { parseApprovalContinuation } from "./approvalContinuation";
import { assistantFollowUpUserIds, turnDurationsByAssistantId } from "./assistantFollowUps";
import { tailInFlightIndex } from "./tailInFlight";
import { messageAbort } from "./turns/messageAbort";
import { ApprovalContinuationCard } from "./ApprovalContinuationCard";
import { liveQuotaIndex } from "./liveQuotaIndex";
import { messageRenderFieldsEqual } from "./messageItemEquality";
import { parseCompactions } from "./status/inlineCompaction";
import { AutoNewChip, CompactionChip, messageAutoNewPercent, messageCompactionOutcome as compactionOutcome } from "./status/InlineCompactionStatus";
import PersonaChangeDivider, { personaChangeOf } from "./PersonaChangeDivider";
import { useVoiceCallControls } from "../voiceCallControls";
import { useCallSpokenWordHighlight } from "./voice/callSpokenWord";
import { QueuedMessageEditor } from "./QueuedMessageEditor";
import { useQueuedEdit } from "./queuedEdit";
import { CallLiveMessage, newestUserMessage } from "./CallLiveMessage";
import { useViewerAuthor } from "./useViewerAuthor";

// Memoized message component - only re-renders when content or streaming state changes
const EMPTY_CALLS: ToolActivityCall[] = [];

const MessageItem = React.memo(({
  scrollKey,
  message: stored,
  streamState,
  presentationState,
  selectedBot,
  selectedBotAuthor,
  selectedUser,
  onDelete,
  onAbort,
  stopTurnId,
  onLinkToTask,
  onOpenLightbox,
  interleaveCalls,
  interrupts,
  renderInterrupt,
  turnDurationMs,
  liveQuota = true,
  latestSpoken = false,
  latestSpokenId,
  livePrompt,
  pendingTurn,
  onHeight,
}: {
  livePrompt?: Message;
  pendingTurn?: boolean;
  onHeight?: (height: number) => void;
  message: Message;
  scrollKey?: TurnScrollKey;
  streamState: MessageStreamState;
  presentationState: ChatAuthorPresentationState;
  selectedBot: string;
  selectedBotAuthor: MessageAuthor;
  selectedUser: string;
  onDelete?: (id: string) => void;
  onAbort?: () => void;
  stopTurnId?: string | null;
  onLinkToTask?: (messageId: string) => void;
  onOpenLightbox?: (attachments: MessageAttachment[], index: number) => void;
  interleaveCalls?: ToolActivityCall[];
  interrupts?: TurnInterrupt[];
  renderInterrupt?: (interrupt: TurnInterrupt) => React.ReactNode;
  /** Prompt-to-reply duration for committed assistant turns. */
  turnDurationMs?: number;
  /** Newest assistant turn shows live account quota; older ones their stored snapshot. */
  liveQuota?: boolean;
  /** The chat's latest spoken reply keeps its audio bar (TASK-3786). */
  latestSpoken?: boolean;
  /** The same for a reply still being written: its live key. */
  latestSpokenId?: string | null;
}) => {
  // TASK-3893: a reply cut to what the user heard still shows all of its text.
  const heardReply = useHeardReplies((s) => (stored.role === "assistant" && stored.id ? s.byId[stored.id] : undefined));
  const message = wholeReply(stored, heardReply);
  // TASK-2733: a persona switch is a divider, not anyone's message.
  const personaChange = personaChangeOf(message);
  if (personaChange !== undefined) return <PersonaChangeDivider persona={personaChange} />;
  const isUserRole = message.role === "user";
  const presentation = chatAuthorPresentation(message.author, isUserRole ? undefined : selectedBotAuthor, presentationState);
  if (!presentation) return null;
  const { author, palette } = presentation;
  const isSelf = isMessageAuthorSelf(author, selectedUser);

  // Assistant turns render through the single unified renderer (same one the
  // streaming InFlightBubble uses) — text segments + interleaved tool blocks.
  // Protocol role chooses that renderer; author identity chooses its chrome.
  if (!isUserRole) {
    const credentialError = detectCredentialError(message.content);
    const turn = (
      <AssistantTurn
        scrollKey={scrollKey?.key} scrollAlias={scrollKey?.liveAlias}
        content={message.content || ""}
        heard={heardReply?.segments ? { messageId: message.id!, segments: heardReply.segments } : undefined}
        reasoning={message.reasoning}
        reasoningSegments={message.reasoningSegments}
        calls={interleaveCalls ?? EMPTY_CALLS}
        streaming={streamState.isStreaming}
        botId={selectedBot}
        author={author}
        isSelf={isSelf}
        palette={palette}
        attachments={message.attachments}
        interrupts={interrupts}
        renderInterrupt={renderInterrupt}
        onOpenLightbox={onOpenLightbox}
        bubbleFooter={<ResponseAudioPlayer messageId={message.id} initial={message.responseAudio} palette={palette} latest={latestSpoken} />}
        footer={
          <>
            {credentialError && <CredentialErrorCard provider={credentialErrorProvider(message.content)} />}
            {detectModelFailure(message.content) && <ModelFailureCard botSlug={selectedBot} />}
            <AssistantFooter
              message={message}
              streamState={streamState}
              selectedBot={selectedBot}
              onDelete={onDelete}
              onAbort={onAbort}
              turnDurationMs={turnDurationMs}
              liveQuota={liveQuota}
            />
          </>
        }
      />
    );
    return <InFlightBubble botId={selectedBot} userMessageId={livePrompt?.id} promptTimestamp={livePrompt?.timestamp}
      replyToMessageId={message.replyToMessageId} savedCompactions={parseCompactions(message.tokenUsage?.compactions)}
      scrollKey={livePrompt ? scrollKey?.liveAlias : scrollKey?.key}
      author={author} isSelf={isSelf} palette={palette} calls={interleaveCalls}
      interrupts={interrupts} renderInterrupt={renderInterrupt} pendingTurn={pendingTurn}
      onHeight={onHeight} ownRow committed={livePrompt ? undefined : turn.props} typingDots={false} latestSpokenId={latestSpokenId} />;
  }

  // Keep the durable turn anchor, but only the bot's reply is chat content.
  if (isHiddenPrompt(message)) return null;

  // Approval continuation messages are internal plumbing, not authored chat.
  const approvalContinuation = parseApprovalContinuation(message.content);
  if (approvalContinuation) {
    return (
      <ApprovalContinuationCard
        continuation={approvalContinuation}
        timestamp={formatMessageTimestamp(message.timestamp)}
        animate={message.animate !== false}
      />
    );
  }

  return (
    <UserMessage
      message={message}
      author={author}
      palette={palette}
      isSelf={isSelf}
      isOutgoing={isMessageAuthorOutgoing(author, selectedUser, selectedBot)}
      streamState={streamState}
      onDelete={onDelete}
      onAbort={onAbort}
      stopBotId={selectedBot}
      stopTurnId={stopTurnId}
      onLinkToTask={onLinkToTask}
      onOpenLightbox={onOpenLightbox}
    />
  );
}, (prev, next) =>
  prev.scrollKey?.key === next.scrollKey?.key && prev.scrollKey?.liveAlias === next.scrollKey?.liveAlias && prev.message.content === next.message.content &&
  prev.streamState.isStreaming === next.streamState.isStreaming &&
  prev.streamState.startedAt === next.streamState.startedAt &&
  prev.message.timestamp === next.message.timestamp &&
  prev.message.completedAt === next.message.completedAt && prev.message.sessionResumption === next.message.sessionResumption &&
  prev.message.author === next.message.author &&
  prev.message.imageDataUrls === next.message.imageDataUrls &&
  prev.message.attachments === next.message.attachments &&
  prev.message.tokenUsage === next.message.tokenUsage &&
  prev.message.model === next.message.model &&
  messageRenderFieldsEqual(prev.message, next.message) &&
  prev.presentationState === next.presentationState &&
  prev.selectedBot === next.selectedBot &&
  prev.selectedBotAuthor === next.selectedBotAuthor &&
  prev.selectedUser === next.selectedUser &&
  prev.onDelete === next.onDelete &&
  prev.onAbort === next.onAbort &&
  prev.stopTurnId === next.stopTurnId &&
  prev.onLinkToTask === next.onLinkToTask &&
  prev.onOpenLightbox === next.onOpenLightbox &&
  prev.turnDurationMs === next.turnDurationMs &&
  prev.liveQuota === next.liveQuota &&
  prev.latestSpoken === next.latestSpoken && prev.latestSpokenId === next.latestSpokenId &&
  prev.interleaveCalls === next.interleaveCalls &&
  prev.interrupts === next.interrupts &&
  prev.renderInterrupt === next.renderInterrupt &&
  prev.livePrompt === next.livePrompt && prev.pendingTurn === next.pendingTurn && prev.onHeight === next.onHeight
);
MessageItem.displayName = "MessageItem";


// ---- MessageList wrapper -------------------------------------------------

export interface MessageListProps {
  // Data
  messages: Message[];
  activityForMessage: Record<string, ToolActivityCall[]>;
  selectedBotPendingTurns: Map<string, string>;
  hasMore: boolean;
  oldestTimestamp: number | null;

  // Streaming state
  /** A send is in progress or its reply is streaming to this window. */
  isLoading: boolean;
  isLoadingHistory: boolean;
  /** Set when this conversation's history failed to load; loads it again. */
  onRetryHistory?: () => void;
  isLoadingOlder: boolean;
  isLoadingActivity: boolean;
  historyPrimed: boolean;
  activityError: string | null;
  activeStreamingMessageId: string | null;

  // Conversation identity context
  selectedBot: string;
  selectedBotAuthor: MessageAuthor;
  selectedUser: string;
  colorMap: BotColorMap;
  authorLookups?: Omit<ChatAuthorPresentationState, "colorMap" | "viewerId">;
  isAgentBot: boolean;

  // Layout
  messageBottomInset: number;

  // Refs forwarded down from ChatUI
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  messagesEndRef: React.RefObject<HTMLDivElement | null>;
  /** Live scroll-lock snapshot (mode/at-bottom). Read inside the virtualizer's
   *  compensation predicate to pick the locked vs. following rule. */

  // Stream context (used by the inline non-agent abort handler + per-message stream state)
  chatStream: ReturnType<typeof useChatStream>;

  // Imperative callbacks
  handleScroll: () => void;
  /** Synchronous, mode-aware scroll position-hold (following → pin to bottom;
   *  locked → restore the anchored pixel). MessageList drives it from a
   *  useLayoutEffect keyed to the virtualizer's getTotalSize() so the
   *  correction lands in the SAME commit that repositions rows, before paint —
   *  closing the move-then-snap gap the deferred ResizeObserver left open. */
  restoreLockedAnchor: () => void;
  handleUserScrollIntent: () => void;
  loadOlderMessages: () => void | Promise<unknown>;
  /** True iff more messages exist newer than the currently-loaded tail.
   *  Used for the forward pagination trigger when the user scrolls toward
   *  the bottom of a deep-link window. */
  hasMoreNewer?: boolean;
  /** Forward-direction loader, symmetric to `loadOlderMessages`. Wired into
   *  a scroll-near-bottom trigger inside the virtualizer. */
  loadNewerMessages?: () => void | Promise<unknown>;
  /** Message ID landed on via the `/chat/<bot>?message=<id>` deep link.
   *  When set, the virtualizer scrolls the matching row into view once on
   *  first paint after the messages array contains the row. */
  anchorMessageId?: string | null;
  /** Message ID that should briefly render a highlight ring to draw the
   *  user's eye after a deep-link landing. Cleared by ChatUI after a TTL. */
  highlightedMessageId?: string | null;
  /** Fired once the anchor row's visible rect is verified to be in the
   *  viewport. ChatUI uses this to drop the loading curtain so the user
   *  doesn't see the virtualizer's settle cascade.
   *  Idempotent: MessageList may call it more than once across re-renders. */
  onAnchorReady?: () => void;
  /** Imperative request to jump the viewport to a specific user prompt row.
   *  MessageList owns the virtualizer, so it performs the actual scroll. */
  promptJumpRequest?: PromptJumpRequest | null;
  /** Fired when a prompt-jump request has settled (or timed out) so the
   *  caller can clear the one-shot request object. */
  onPromptJumpSettled?: () => void;
  handleDeleteMessage: (id: string) => void;
  handleAbortTurn: (turnId: string) => void | Promise<void>;
  handleAbortAgent: () => void | Promise<void>;
  setIsLoading: (v: boolean) => void;
  openLightbox: (attachments: MessageAttachment[], index: number) => void;
  sessionId: string | null;
}

function MessageList(props: MessageListProps): React.ReactElement {
  const {
    messages: allMessages,
    activityForMessage,
    selectedBotPendingTurns,
    hasMore,
    isLoading,
    isLoadingHistory,
    onRetryHistory,
    isLoadingOlder,
    isLoadingActivity,
    historyPrimed,
    activityError,
    activeStreamingMessageId,
    selectedBot,
    selectedBotAuthor,
    selectedUser,
    colorMap,
    authorLookups,
    isAgentBot,
    messageBottomInset,
    scrollContainerRef,
    messagesEndRef,
    chatStream,
    handleScroll,
    restoreLockedAnchor,
    handleUserScrollIntent,
    loadOlderMessages,
    hasMoreNewer = false,
    loadNewerMessages,
    anchorMessageId = null,
    highlightedMessageId = null,
    onAnchorReady,
    promptJumpRequest = null,
    onPromptJumpSettled,
    handleDeleteMessage,
    handleAbortTurn,
    handleAbortAgent,
    setIsLoading,
    openLightbox,
    sessionId,
  } = props;
  // TASK-4093: an open queued message is its edit box, not also its old row.
  const queuedEdit = useQueuedEdit(selectedBot, selectedUser);
  const editedHere = queuedEdit && queuedEdit.phase !== "holding" && (queuedEdit.sessionId || null) === (sessionId || null) ? queuedEdit : null;
  const editedId = editedHere?.messageId;
  const rawMessages = useMemo(
    () => (editedId && allMessages.some((m) => m.id === editedId) ? allMessages.filter((m) => m.id !== editedId) : allMessages),
    [allMessages, editedId],
  );
  // A send outside a call paints its own bubble while it is on its way.
  const editorShown = editedHere && !(editedHere.phase === "sending" && editedHere.attempt?.id) ? editedHere : null;

  // TASK-705: build a Link-to-task-per-turn handler out of what MessageList
  // already knows. The button only exists on isSelf user turns (gated inside
  // UserMessage), and the session must be an explicit thread URL (a canonical
  // UUID) — sessionId is null for the continuous `/chat/:bot` view, in which
  // case we hide the action rather than guess.
  const openLinkTurnModal = useLinkTaskModalStore((s) => s.openLinkTurn);
  const handleLinkToTask = useMemo<((messageId: string) => void) | undefined>(() => {
    if (!sessionId || !isCanonicalUuid(sessionId) || !selectedBot) return undefined;
    return (messageId: string) => {
      openLinkTurnModal({
        sessionId,
        botId: selectedBot,
        triggerMessageId: messageId,
      });
    };
  }, [sessionId, selectedBot, openLinkTurnModal]);

  const presentationState = useMemo(() => ({
    colorMap, viewerId: selectedUser, paletteReady: true, viewerAuthor: null,
    viewerPending: false, botPending: false, ...authorLookups,
  }), [colorMap, selectedUser, authorLookups]);

  // Flush-stable inputs for memoized rows (TASK-1339).
  const streamPhases = useStreamPhases(chatStream.streams), { cancelStream } = chatStream;
  const cancelSelectedStream = useCallback(() => { cancelStream(selectedBot); setIsLoading(false); }, [cancelStream, selectedBot, setIsLoading]);
  const {
    messages: timelineMessages,
    interruptsBySourceMessageId,
    hostMessageIdByInterruptId,
    renderInterrupt,
  } = useInterruptTimeline({
    messages: rawMessages,
    streamPhases,
    presentationState,
    selectedUser,
    selectedBot,
    onDelete: handleDeleteMessage,
    onOpenLightbox: openLightbox,
    highlightedMessageId,
  });

  // Build the set of user-message IDs whose turns are actually in flight
  // right now. Used to decide which AgentActivityRow gets the "pending" /
  // auto-expand treatment. Previously we used `(isAgentBot && isStreaming)`
  // as a proxy, but that flips every prior row's `pending` from false→true
  // the instant the user submits a new message — re-firing
  // AgentActivityRow's auto-expand effect and making historical tool calls
  // "pop up" again.
  //
  // (TASK-flash-fix polish) useMemo the Set so its reference is stable
  // across re-renders whose inputs didn't change. AgentActivityRow's
  // `pending` prop is derived from `activeUserMessageIds.has(messageId)`,
  // and while the boolean result is the same when inputs are stable, the
  // Set object itself used to be rebuilt every render — which made it
  // tempting (and dangerous) for any future memoization downstream to
  // depend on Set identity. Cheap insurance.
  const activeUserMessageIds = React.useMemo(() => {
    const s = new Set<string>();
    if (activeStreamingMessageId) s.add(activeStreamingMessageId);
    if (isAgentBot) {
      for (const [, userMsgId] of selectedBotPendingTurns) {
        if (userMsgId) s.add(userMsgId);
      }
    }
    return s;
  }, [activeStreamingMessageId, isAgentBot, selectedBotPendingTurns]);
  // In-flight presentation also covers a send whose queued receipt has ended
  // its local stream but whose server turn_start hasn't landed yet, so the
  // typing bubble stays in its slot instead of unmounting for ~300ms and
  // shifting the list (TASK-2126). Stop/abort keeps using activeUserMessageIds.
  const startingTurns = useStartingOrdinaryTurns((store) => store.messages);
  const serverTurnCount = useChatStore((store) => (store.activeTurnsByBot[selectedBot] ?? []).length);
  const inFlightUserMessageIds = React.useMemo(() => {
    const starting = startingQueuedMessageIds(startingTurns, selectedBot, {
      isAgentBot,
      botBusy: activeUserMessageIds.size > 0 || serverTurnCount > 0,
    });
    if (starting.size === 0) return activeUserMessageIds;
    return new Set([...activeUserMessageIds, ...starting]);
  }, [activeUserMessageIds, startingTurns, selectedBot, isAgentBot, serverTurnCount]);
  // TASK-3660: a send held for the next turn always shows below the live turn.
  // The live reply row is always the list's last row, so held sends render
  // after the list instead of between the running prompt and its reply.
  // TASK-3743: every agent send is queued for a moment. One that is starting
  // now isn't held: it keeps its row instead of leaving the list and returning.
  const heldSends = useOrdinaryQueuedDeliveries((store) => store.messages);
  const { messages, heldTail } = useMemo(
    () => splitHeldSends(timelineMessages, heldSends, selectedBot, inFlightUserMessageIds),
    [timelineMessages, heldSends, selectedBot, inFlightUserMessageIds],
  );

  const activeBotStreams = React.useMemo(
    () => Object.values(chatStream.streams).filter((stream) => stream.botId === selectedBot),
    [chatStream.streams, selectedBot],
  );
  const answeredUserMessageIds = React.useMemo(() => assistantFollowUpUserIds(messages), [messages]);
  const turnDurations = React.useMemo(() => turnDurationsByAssistantId(messages), [messages]);
  const latestAssistantIndex = React.useMemo(() => liveQuotaIndex(messages, hasMoreNewer), [messages, hasMoreNewer]);
  const latestSpoken = useLatestSpokenId(messages, hasMoreNewer);
  const tailInFlightMessageIndex = tailInFlightIndex(messages, inFlightUserMessageIds, answeredUserMessageIds);
  const authorForInFlightMessage = (userMessageId: string) =>
    activeBotStreams.find((candidate) => candidate.userMessageId === userMessageId)?.assistantMessage.author;
  // ─── Virtualization (TASK-238) ──────────────────────────────────────────
  // Render only the message bubbles within the visible viewport (+ buffer),
  // so DOM weight stays bounded regardless of session length.
  //
  // Key design decisions:
  //   • The OUTER scroll container is unchanged — `scrollContainerRef` still
  //     owns the scroll event, scrollTop, scrollHeight, and the ResizeObserver
  //     in ChatUI.tsx that watches content growth for sticky-bottom behavior.
  //     `useVirtualizer` is headless: it just renders absolutely-positioned
  //     rows inside a placeholder div whose height equals `getTotalSize()`.
  //     The existing prepend-anchor logic in `loadOlderMessages` (snapshot
  //     `container.scrollHeight`, restore after render) keeps working because
  //     `scrollHeight` grows when prepended messages get measured.
  //   • Prologue chrome (Load-older button, loading rows, empty state)
  //     stays OUTSIDE the virtualizer — it's small, conditional, and would
  //     just complicate row indexing.
  //   • One virtual row per `messages[i]`. The row wraps the existing
  //     MessageItem + InFlightBubble + animation pill + AgentActivityRow
  //     combo unchanged, so per-message render logic doesn't move.
  //   • `data-msg-id` is sprinkled on each virtual row wrapper so the
  //     acceptance-criteria DOM count check
  //     (`document.querySelectorAll('[data-msg-id]').length`) works.
  //
  // Known trade-off: when a virtual row scrolls FAR off-screen (past
  // `overscan` rows) the React subtree unmounts, which resets transient local
  // UI state such as copy-feedback. `overscan: 16` keeps nearby rows mounted;
  // tool-card expansion is retained separately by ToolCardExpansionMemory.
  // TASK-280: the virtualizer no longer writes scrollTop. Position holding —
  // both the bottom-pin while following and the anchored-pixel hold while the
  // reader has scrolled up — is owned entirely by the single scroll controller
  // (viewport/useChatScrollLock.ts) via a ResizeObserver on the content
  // wrapper. The old per-row mode-aware predicate
  // (viewport/lockedScrollCompensation.ts, now deleted) could only reason about
  // a row's PRE-resize start/end, so it was correct only under the assumption
  // "a turn is one row that grows at its bottom" — which every renderer change
  // (interleaved AssistantTurn, tool-density controls, mid-row card expansion)
  // silently broke, surfacing as the recurring "scroll lock stopped working"
  // reports. Disabling the library default here guarantees exactly ONE scrollTop
  // writer, and the controller's anchored-pixel hold is structure-agnostic so no
  // renderer change can reach scroll again.
  //
  const rows = useMemo(() => completionRows(messages, tailInFlightMessageIndex), [messages, tailInFlightMessageIndex]);
  // TASK-2948: in a call with this bot, the bot's spoken word is lit in its
  // reply bubble. TASK-2990: the caller's words go to the composer.
  const inCallHere = useVoiceCallControls((s) => !!s.controls && s.controls.callBot === selectedBot);
  // TASK-3044: room under the transcript's end for the call bar floating over it.
  const callBarClearance = useVoiceCallControls((s) => (s.callBarClearance && s.callBarClearance.bot === selectedBot ? s.callBarClearance.px : 0));
  const spokenReply = useVoiceCallControls((s) => (inCallHere ? s.botReply : ""));
  const speaking = useVoiceCallControls((s) => s.botHeard || ["speaking_tts", "streaming_text"].includes(s.controls?.conversationPhase ?? ""));
  useCallSpokenWordHighlight(scrollContainerRef, spokenReply, inCallHere && speaking);
  // TASK-3044: the caller's live utterance is the last item; this is the
  // newest user message it hands off to once sent.
  // TASK-3081: from the raw transcript, not the projected one. An utterance
  // spoken while the bot is mid-reply is saved as an interrupt and renders
  // inside that reply; the projected list hides it, so the live bubble never
  // saw its row land and both showed until the call moved on.
  const lastUserMessage = useMemo(() => newestUserMessage(rawMessages, selectedUser), [rawMessages, selectedUser]);
  // The live bubble renders with the author and palette the sent message will
  // have: the viewer's last own message, else the viewer's profile, through
  // the same presentation the user row uses.
  const presentsLive = inCallHere || !!editorShown;
  const viewerAuthor = useViewerAuthor(presentsLive ? selectedUser : null);
  const livePresentation = useMemo(() => {
    if (!presentsLive) return null;
    let author: MessageAuthor | null = null;
    for (let i = messages.length - 1; i >= 0 && !author; i--) {
      const m = messages[i]!;
      if (m.role === "user" && m.author && isMessageAuthorSelf(m.author, selectedUser)) author = m.author;
    }
    const p = chatAuthorPresentation(author ?? viewerAuthor, undefined, presentationState);
    return p ? { ...p, isOutgoing: isMessageAuthorOutgoing(p.author, selectedUser, selectedBot) } : null;
  }, [presentsLive, messages, viewerAuthor, presentationState, selectedUser, selectedBot]);
  // TASK-2749: computed on the post-fold transcript, never on the live reply
  // placeholder, so a streaming tail can't flash a divider that then vanishes.
  const liveSessions = useMessageSessions((store) => store.byKey);
  // TASK-3888: which rows belong to a side chat, and where it started and ended.
  const sideRows = useSideTimeline(messages, selectedBot, selectedUser, { hasOlder: hasMore, hasNewer: hasMoreNewer });
  const dreamsById = useDreams((s) => s.byId);
  const dreams = useMemo(() => placeDreams(dreamsById, rawMessages, messages, hasMoreNewer), [dreamsById, rawMessages, messages, hasMoreNewer]);
  const dividerSessions = useMemo(
    () => sessionDividers(messages, (message) => liveMessageSession(liveSessions, selectedBot, message.id), (_, index) => !!sideRows.sessions[index]),
    [messages, liveSessions, selectedBot, sideRows],
  );
  const rowMessages = useMemo(() => rows.map(row => row.message), [rows]);
  const scrollKeys = useMemo(() => turnScrollKeys(rowMessages), [rowMessages]);
  const liveRowIndex = rows.at(-1)?.livePrompt ? rows.length - 1 : -1;
  const messageRenderKeys = useMemo(() => rows.map(row => row.key), [rows]);

  // Live and committed content now share a measured reply slot. Keep the
  // content-aware estimate as a fallback for initially unmeasured/history rows
  // and terminal-only changed-files chrome; ResizeObserver owns real sizes.
  const lastInFlightHeightRef = useRef(0);
  const reportInFlightHeight = useCallback((h: number) => {
    if (h > 0) lastInFlightHeightRef.current = h;
  }, []);

  const estimateRowSize = useCallback(
    (index: number) => {
      const m = rowMessages[index];
      if (!m) return 120;
      // Measured sizes win; estimates matter only before a row is measured.
      const content = m.content || "";
      const wrapLines = Math.ceil(content.length / 70);
      const hardBreaks = (content.match(/\n/g)?.length ?? 0);
      let h = 64 + (wrapLines + hardBreaks) * 28; // bubble chrome + text lines
      if (m.role === "assistant") {
        // Assistant turns render their tool cards inline (collapsed ≈ 48px).
        const calls = turnToolCalls(messages, index, activityForMessage);
        if (calls) h += calls.length * 48;
        if (index === messages.length - 1) {
          // Never below the height the reply had live, so the row cannot
          // collapse and re-expand during the live → committed handoff.
          h = Math.max(h, lastInFlightHeightRef.current);
        }
      }
      return Math.max(96, h);
    },
    [messages, rowMessages, activityForMessage],
  );

  // A committed row's resize must reach the box height before paint, or the
  // followed bottom flashes flush against the composer (TASK-2813).
  const sameFrameRowResize = useSameFrameRowResize(liveRowIndex >= 0);

  // TanStack Virtual's mutable methods cannot be React Compiler memoized; this instance stays imperative.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    measureElement: sameFrameRowResize.measureElement,
    onChange: sameFrameRowResize.onChange,
    // The live tail stays mounted in normal flow even when the reader is far
    // above it. At commit the same keyed row becomes virtual/absolute.
    rangeExtractor: useCallback((range) => {
      const indexes = defaultRangeExtractor(range);
      if (liveRowIndex >= 0 && !indexes.includes(liveRowIndex)) indexes.push(liveRowIndex);
      return indexes;
    }, [liveRowIndex]),
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: estimateRowSize,
    // Bumped from 8 → 16 to keep streaming/tool rows mounted further
    // off-screen. Each unmount/remount during agent iteration reverts the
    // row's measured size to `estimateSize()` for a frame, which causes a
    // total-size pop and visibly shifts adjacent rows (especially nasty
    // when the user has scrolled up to read mid-stream tool output).
    overscan: 16,
    // Prompt-owned reply keys survive the live→terminal swap.
    getItemKey: useCallback(
      (index: number) => messageRenderKeys[index] ?? `idx-${index}`,
      [messageRenderKeys],
    ),
  });

  // Assign before row refs measure; passing this as an option does nothing.
  configureChatVirtualizer(virtualizer);

  // In-phase scroll correction — the real fix for "moves then snaps back up".
  // Virtual rows sit at a translateY from the virtualizer's React state, so a
  // row resize repositions the rows below it one frame LATE (re-render), and
  // the controller's ResizeObserver corrects scrollTop a frame later still:
  // frame B paints the shift (the "move"), frame C writes it back (the "snap").
  // getTotalSize() changes on that same re-render, so this layout effect fires
  // in the SAME commit that moves the rows — after DOM mutation, before paint —
  // and restoreLockedAnchor() (pin-to-bottom while following, anchored-pixel
  // restore while locked) corrects scrollTop before the shift ever paints. The
  // RO stays a backstop for resizes that don't ride a virtualizer commit
  // (image/font decode); shared idempotent core, so the overlap is harmless.
  // No loop: a scrollTop write doesn't change getTotalSize.
  const virtualTotalSize = virtualizer.getTotalSize();
  const terminalGeometryKey = useMemo(() => {
    const tail = messages[messages.length - 1];
    return `${messages.length}:${tail?.id ?? ""}`;
  }, [messages]);
  useLayoutEffect(() => {
    restoreLockedAnchor();
  }, [virtualTotalSize, terminalGeometryKey, restoreLockedAnchor]);

  // Deep-link landing — scroll the anchor row into view once it lands, then
  // leave it alone. Guarded by a ref that is set only when the anchor has
  // actually LANDED (not merely when the loop starts), so:
  //   - user scrolling after landing doesn't get yanked back while the anchor
  //     stays in the URL, but
  //   - a `messages` change mid-flight (the around-window load, a tool-activity
  //     merge, a background sync) that re-runs this effect and cancels the
  //     in-progress settle loop RESTARTS it instead of abandoning the anchor
  //     wherever the coarse scroll left it. Marking "landed" at start (the old
  //     behavior) stranded cross-bot deep links ~1000px off whenever the window
  //     load and the settle loop raced.
  //
  // Landing target depends on the anchor's height:
  //   - Rows that FIT the viewport are centered, so the user sees the
  //     surrounding conversation at a glance.
  //   - Rows TALLER than the viewport (multi-thousand-pixel assistant
  //     responses) can't be centered without pushing their start — and the
  //     whole highlight ring — off both edges of the viewport, so the jumped-to
  //     message ends up looking un-highlighted / un-isolated (you land in the
  //     middle of a wall of text). Those are TOP-aligned instead, so the start
  //     of the message and the ring's top edge are visible.
  //
  // The final landing is applied as a DIRECT scrollTop correction measured from
  // the row's real DOM rect rather than trusting `virtualizer.scrollToIndex`'s
  // math. scrollToIndex derives its target from the virtualizer's height cache,
  // which for a fresh window (esp. a cross-bot deep link, where none of the 30
  // rows above the anchor are measured yet) is still all estimates — so its
  // "center" can land the anchor ~1000px off and never converge. Measuring the
  // rendered rect is exact regardless of how settled the estimates are. The
  // scroll controller is SUSPENDED during the landing (useChatHistory keys it to
  // anchorLandingId), so these scrollTop writes aren't fought.
  const landedAnchorRef = useRef<string | null>(null);
  useEffect(() => {
    if (!anchorMessageId) {
      landedAnchorRef.current = null;
      return;
    }
    if (landedAnchorRef.current === anchorMessageId) return;
    const anchorHostId = hostMessageIdByInterruptId[anchorMessageId] ?? anchorMessageId;
    const idx = messages.findIndex((m) => m.id === anchorHostId);
    if (idx < 0) return;

    // Mark the anchor as landed and drop the curtain. Called only from the two
    // terminal states (settled-in-view, or the attempt-cap safety) — never on a
    // cancellation, so a restart owns re-landing rather than the abandoned run.
    const markLanded = () => {
      landedAnchorRef.current = anchorMessageId;
      onAnchorReady?.();
    };

    // Probe the anchor's real rendered position. Returns the signed scrollTop
    // delta that would land it (positive ⇒ scroll down), whether it's already
    // landed within tolerance, and its measured height (so the caller can wait
    // for measureElement to settle before signaling ready — otherwise we'd
    // declare success while the row is still at its 120px estimate and then
    // watch the layout jolt as the real height fills in).
    const probeAnchorAlignment = (): { aligned: boolean; delta: number; height: number } | null => {
      const el = scrollContainerRef.current;
      if (!el) return null;
      const row = el.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(anchorMessageId)}"]`);
      if (!row) return null;
      const { tall, delta, height } = rowLanding(el, row);
      // 200px tolerance so a partial off-center is forgiven — exact pixel
      // landing isn't necessary for "I've arrived."
      const tolerance = tall ? 8 : Math.max(200, height * 0.25);
      return { aligned: Math.abs(delta) <= tolerance, delta, height };
    };

    let cancelled = false;
    let attempts = 0;
    let lastHeight = -1;
    let stableFrames = 0;
    // 2 consecutive matching frames is enough — height stops oscillating
    // once measureElement reports the same value twice. Bumping higher
    // delays the curtain drop without buying meaningful stability.
    const STABILITY_FRAMES = 2;
    const settle = () => {
      // Cancelled by a restart (anchor change / messages churn): stand down
      // silently and let the fresh run land it — do NOT mark landed here.
      if (cancelled) return;
      if (attempts >= 24) {
        // Safety: land anyway after enough attempts so the curtain can't trap
        // a slow / broken layout indefinitely.
        markLanded();
        return;
      }
      attempts += 1;
      const el = scrollContainerRef.current;
      const probe = probeAnchorAlignment();
      if (!probe) {
        // Anchor not in the DOM yet — it's virtualized off-screen. Use the
        // virtualizer to bring it into the render window; once it mounts we
        // switch to the exact rect-measured correction below.
        virtualizer.scrollToIndex(idx, { align: "center" });
        requestAnimationFrame(() => {
          if (!cancelled) setTimeout(settle, 80);
        });
        return;
      }
      // Exact, estimate-independent landing.
      if (el && Math.abs(probe.delta) > 1) {
        el.scrollTop += probe.delta;
      }
      requestAnimationFrame(() => {
        if (cancelled) return;
        const after = probeAnchorAlignment();
        if (!after) {
          setTimeout(settle, 80);
          return;
        }
        // Compare rounded heights — sub-pixel float jitter from
        // getBoundingClientRect would otherwise reset the stability count
        // on every frame even when the row is settled.
        const rounded = Math.round(after.height);
        if (rounded === lastHeight) {
          stableFrames += 1;
        } else {
          stableFrames = 0;
          lastHeight = rounded;
        }
        // Declare ready only when the row is landed AND its measured height has
        // held still for a few consecutive frames (the measureElement /
        // markdown / code-highlight cascade has settled).
        if (after.aligned && stableFrames >= STABILITY_FRAMES) {
          markLanded();
          return;
        }
        setTimeout(settle, 80);
      });
    };
    requestAnimationFrame(settle);

    return () => {
      cancelled = true;
    };
  }, [anchorMessageId, hostMessageIdByInterruptId, messages, virtualizer, scrollContainerRef, onAnchorReady]);

  const promptHostId = promptJumpRequest
    ? hostMessageIdByInterruptId[promptJumpRequest.messageId] ?? promptJumpRequest.messageId
    : null;
  const promptTargetIndex = promptHostId ? messages.findIndex((m) => m.id === promptHostId) : -1;
  usePromptJump(promptJumpRequest, promptTargetIndex, scrollContainerRef, virtualizer, onPromptJumpSettled);

  // Forward pagination — when the user scrolls within ~600px of the bottom of
  // the loaded set AND more messages exist beyond it (set by the deep-link
  // landing path), kick off `loadNewerMessages`. Stays inactive on the
  // legacy newest-first load path because hasMoreNewer is false there.
  const newerLoaderInflightRef = useRef(false);
  const onScrollCombined = useCallback(() => {
    handleScroll();
    if (!hasMoreNewer || !loadNewerMessages) return;
    if (newerLoaderInflightRef.current) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distance < 600) {
      newerLoaderInflightRef.current = true;
      Promise.resolve(loadNewerMessages()).finally(() => {
        // Tiny breathing room so the next page request doesn't fire on the
        // same scroll tick if the state hasn't propagated yet.
        window.setTimeout(() => {
          newerLoaderInflightRef.current = false;
        }, 100);
      });
    }
  }, [handleScroll, hasMoreNewer, loadNewerMessages, scrollContainerRef]);

  return (
    <ToolCardExpansionMemory><DeferredToolCards scrollerRef={scrollContainerRef}><ManualSpeakProvider selectedBot={selectedBot}>
    <div
      ref={scrollContainerRef}
      tabIndex={0} aria-label="Conversation messages" data-composer-enter-background
      onScroll={onScrollCombined}
      onWheelCapture={handleUserScrollIntent}
      onTouchMoveCapture={handleUserScrollIntent}
      // NOTE: deliberately NO onPointerDownCapture here. A plain tap is not
      // scroll intent — on mobile, tapping the composer fires pointerdown,
      // then the keyboard opens and resizes the viewport, and the resulting
      // scroll event landed inside the 250ms intent window → the transcript
      // spuriously locked and auto-follow died. Real scroll gestures always
      // produce wheel / touchmove / scroll-key events, which are captured.
      // `historyPrimed` gates the scroll container's opacity (not visibility).
      // We previously used `invisible`, which made any re-flip render as a hard
      // pop — the entire message column would disappear and reappear in one
      // frame. `opacity-0` with a short transition turns that into a soft
      // fade-in on the legitimate first-mount-after-history case, and is
      // invisible-to-the-eye on the steady-state case where it's already on.
      className={`chat-transcript flex-1 overflow-y-auto relative z-10 py-2 overscroll-contain transition-opacity duration-150 ${historyPrimed ? "opacity-100" : "opacity-0"}`}
      // `translateZ(0)` promotes the scroll contents onto their own composited
      // layer. The top nav is a fixed `backdrop-filter: blur()` capsule and chat
      // content scrolls *under* it. Without promotion, a paint-only change to a
      // message/tool element sitting behind the bar (e.g. a tool card's
      // hover/border CSS transition) fails to re-sample the blurred backdrop in
      // Chromium, leaving a corrupted block in the nav. Compositing the scroller
      // makes the backdrop read a layer Chrome keeps invalidated, so the glass
      // re-blurs cleanly. (Verified: bug + fix, 2026-05-27.) Note: the nav lives
      // outside this subtree, so this transform does NOT disable its filter — the
      // "no transform on a backdrop-filter ancestor" rule is about ancestors only.
      //
      // Scroll-position stability while reading older content is handled by
      // the virtualizer's JS scroll compensation (see the virtualizer config
      // above), NOT by CSS `overflow-anchor` — iOS Safari doesn't implement
      // scroll anchoring, and absolutely-positioned virtual rows are excluded
      // from anchor candidacy anyway. We explicitly set overflow-anchor: none
      // on the virtualizer wrapper below so Chrome can't double-compensate on
      // top of the virtualizer's adjustments.
      // The bot rail is a fixed OVERLAY, but we still reserve its width so the
      // centered lane never slides under it. Reserving on the right ONLY made
      // `mx-auto` center inside a right-shrunk box → the whole transcript drifted
      // left. Reserve SYMMETRICALLY instead: pad both sides by the rail width so
      // the lane stays centered in the viewport while still clearing the rail on
      // the right. On wide screens the pad is absorbed by the natural gutters
      // (pixel-identical to no-rail centering); on mobile the rail var is forced
      // to 0px so this collapses away. The mobile safe-area gutter stays right-only.
      // Never make this a size container: its height changes with every composer
      // line, and each change would restyle every mounted message (TASK-3863).
      style={{ overflowAnchor: "none", scrollPaddingBottom: `calc(${messageBottomInset}px + var(--chat-history-overlap, 0px))`, paddingLeft: "var(--app-right-panel-width, 0px)", paddingRight: "calc(var(--app-right-panel-width, 0px) + var(--app-chat-right-gutter, 0px))", transform: "translateZ(0)" }}
    >
      <div
        className="relative mx-auto pl-3 pr-2 sm:px-4"
        style={{ maxWidth: "var(--chat-content-max-width, 72rem)" }}
      >
        {/* Left/right gradient drag handles — resize --chat-content-max-width.
            Renders sticky zero-height container; handles stay visible during scroll. */}
        <ChatWidthHandle />
        <div
          data-chat-natural-content="true"
          className="space-y-2 sm:space-y-3 sm:pt-4"
          // Stable padding-top in every state. Previously this wrapper flipped
          // between `pt-[28vh]` (empty conversation, vertically centered welcome)
          // and the small nav-inset (populated). That flip ran on the user's
          // first send and produced a visible "screen flash" — the entire
          // column jumped from middle to top in the same paint as the optimistic
          // user bubble appeared. The empty-state block below now centers
          // itself via `min-h` + flex, so the wrapper itself never reflows.
          // --ops-chat-top-room is constant too: the ops strip comes and goes
          // over the transcript without moving a message (TASK-3752).
          style={{ ...NATURAL_CONTENT_STYLE, paddingTop: 'calc(var(--app-content-top-inset, var(--app-nav-height, 56px)) + var(--ops-chat-top-room, 0px) + var(--event-row-offset, 0px) + 0.75rem)' }}
        >
          {hasMore && !isLoadingHistory && (
            <div className="flex justify-center py-2">
              <button
                type="button"
                onClick={() => {
                  void loadOlderMessages();
                }}
                disabled={isLoadingOlder}
                className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/10 px-3 py-2 text-caption text-white/80 transition-colors hover:border-cyan-200/30 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isLoadingOlder ? "Loading older messages..." : "Load older messages"}
              </button>
            </div>
          )}
          {isLoadingOlder && !hasMore && (
            <div className="flex justify-center py-4">
              <div className="flex gap-1.5 items-center text-white/40 text-body">
                <span className="w-1.5 h-1.5 bg-blue-400/60 rounded-full animate-bounce" />
                <span className="w-1.5 h-1.5 bg-blue-400/60 rounded-full animate-bounce [animation-delay:150ms]" />
                <span className="w-1.5 h-1.5 bg-blue-400/60 rounded-full animate-bounce [animation-delay:300ms]" />
                <span className="ml-2">Loading older messages</span>
              </div>
            </div>
          )}
          {isLoadingHistory && (
            <div className="flex justify-center py-8">
              <div className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-body text-white/70">
                <RefreshCw className="w-4 h-4 animate-spin" />
                Loading conversation...
              </div>
            </div>
          )}
          {/* TASK-3691: a status row never pushes transcript content. Tool
              activity loading for rows already on screen shows nothing; the
              cards fill in where they belong. */}
          {isLoadingActivity && !isLoadingHistory && messages.length === 0 && (
            <div className="flex justify-center py-2">
              <div className="inline-flex items-center gap-2 rounded-lg border border-cyan-400/20 bg-cyan-400/10 px-3 py-1.5 text-caption text-cyan-100/85">
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                Loading agent activity...
              </div>
            </div>
          )}
          {messages.length === 0 && heldTail.length === 0 && !editorShown && !isLoadingHistory && (
            // Self-centering empty state. Lives inside the message wrapper
            // but uses min-h + flex to vertically center without making the
            // wrapper itself change padding (which used to cause a flash
            // the instant the first user message landed in the store).
            <div
              className="flex flex-col items-center justify-center text-center text-white/40"
              style={{ minHeight: 'calc(100vh - var(--app-nav-height, 56px) - var(--ops-chat-top-room, 0px) - 12rem)' }}
            >
              {onRetryHistory ? (
                <div className="w-full max-w-sm text-left">
                  <ErrorState title="This conversation couldn't be loaded." message="Nothing was lost." action={<RetryButton onRetry={onRetryHistory} />} />
                </div>
              ) : (
                <>
                  <Bot className="w-12 h-12 mb-4 opacity-50" />
                  <p className="text-title font-medium">Start a conversation</p>
                  <p className="text-body">Send a message to begin chatting</p>
                </>
              )}
            </div>
          )}

          {/* Virtualized message list. The wrapper's height is driven by
              `virtualizer.getTotalSize()` so the scroll container sees the
              full content height (and the existing prepend-anchor /
              auto-scroll logic in ChatUI.tsx keeps working). Children are
              absolutely positioned at `transform: translateY(${start}px)`
              and only the virtual window + overscan is mounted. */}
          {messages.length > 0 && (
            <div
              className="chat-transcript-rows"
              style={{
                position: "relative",
                height: liveRowIndex >= 0 ? "auto" : `${virtualTotalSize}px`,
                width: "100%",
                // The virtualizer owns scroll compensation for row size
                // changes; opt this subtree out of native scroll anchoring
                // so browsers that support it (Chromium/Firefox) can't apply
                // a second, conflicting adjustment.
                overflowAnchor: "none",
              }}
            >
              {/* Reserve only the historical prefix. The same keyed reply row
                  follows in normal flow while live, then becomes absolute at
                  completion — no reparenting or tool-body remount. */}
              <div key="live-prefix" aria-hidden="true" style={{ height: liveRowIndex >= 0 ? virtualizer.getVirtualItems().find(item => item.index === liveRowIndex)?.start ?? 0 : 0 }} />
              {virtualizer.getVirtualItems().map((vi) => {
                const index = vi.index;
                const { message, livePrompt } = rows[index];
                const messageId = message.id || `message-${index}`;
                const allActivityCalls = activityForMessage[messageId] || EMPTY_CALLS;
                // Interleaved turns (text offsets present) render tools AND
                // answered questions inside AssistantTurn at their timeline
                // slots. Only legacy turns use the user-row layout below, where
                // AskUserQuestion stays OUT of the generic activity card and
                // renders as its own record (InlineQuestion).
                const turnInterleaved = hasInterleaving(allActivityCalls);
                const askCalls = turnInterleaved ? [] : allActivityCalls.filter(isAskUserQuestionCall);
                const activityCalls = askCalls.length > 0
                  ? allActivityCalls.filter((c) => !isAskUserQuestionCall(c))
                  : allActivityCalls;
                const isMessageActive = activeUserMessageIds.has(messageId);
                // Assistant turns interleave the preceding user message's tools.
                const interleaveCalls = turnToolCalls(rowMessages, index, activityForMessage);
                const messageStreamState = getMessageStreamState(streamPhases, message.id);
                // A user message with no assistant follow-up while the bot
                // is busy is pending: it gets its own Stop (messageAbort).
                const hasAssistantFollowUp = answeredUserMessageIds.has(messageId);
                const abort = message.role === "user" && (isMessageActive || isLoading) && !hasAssistantFollowUp
                  ? messageAbort({
                    messageId: message.id, pendingTurns: selectedBotPendingTurns, isAgentBot,
                    abortTurn: handleAbortTurn, abortAgent: handleAbortAgent,
                    cancelStream: cancelSelectedStream,
                  })
                  : undefined;
                const inFlight = message.role === "user" && !hasAssistantFollowUp && index !== tailInFlightMessageIndex
                  ? chatAuthorPresentation(authorForInFlightMessage(messageId), selectedBotAuthor, presentationState) : null;
                return (
                  <div
                    key={vi.key}
                    // `measureElement` registers each row with the
                    // virtualizer's ResizeObserver; it updates the row's
                    // measured height whenever its content reflows (tool
                    // expansion, markdown image load, font swap, etc.) and
                    // recomputes the total size. data-index is required by
                    // the library to map ResizeObserver entries back to
                    // their virtual row index.
                    ref={virtualizer.measureElement}
                    data-index={index}
                    data-virtual-size={vi.size}
                    data-msg-id={messageId}
                    // TASK-576: scroll-anchor identity. Must survive the
                    // live→committed swap at turn end or the locked-mode anchor
                    // dies mid-hold and silently re-bases at the shifted
                    // position. data-msg-id stays the message id for
                    // deep-link/prompt-jump lookups.
                    data-msg-key={String(vi.key)}
                    data-anchor={messageId === anchorMessageId ? "true" : undefined}
                    style={{
                      position: livePrompt ? "relative" : "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: livePrompt ? undefined : `translateY(${vi.start}px)`,
                      // Reproduce the inter-row gap that `space-y-2 sm:space-y-3`
                      // used to provide between siblings. Building it into the
                      // measured height keeps the virtualizer's totalSize +
                      // scroll math correct.
                      // Preserve the measured inter-message gap, but do not add
                      // it after the final row: the composer already owns the
                      // single transcript/composer boundary.
                      paddingBottom: index === rows.length - 1 ? 0 : "22px",
                    }}
                    // Highlight ring fires only while ChatUI's TTL keeps
                    // `highlightedMessageId` populated (~4s after landing).
                    // `transition-shadow` keeps the fade from being a hard pop.
                    className={`rounded-xl transition-shadow duration-500 ${
                      index === rows.length - 1 ? "" : ""
                    } ${
                      messageId === highlightedMessageId
                        ? "ring-2 ring-amber-400/70 shadow-[0_0_30px_-4px_rgba(251,191,36,0.55)]"
                        : ""
                    }`}
                  >
                    {!livePrompt && dreams.before[index]?.map((dream) => <DreamLine key={dream.id} dream={dream} />)}
                    {!livePrompt && sideRows.before[index]?.map((marker) => (
                      <SideChatRow key={`${marker.kind}:${marker.sessionId}`} marker={marker} />
                    ))}
                    {!livePrompt && dividerSessions[index] && (
                      <SessionDivider botId={selectedBot} userId={selectedUser || null} sessionId={dividerSessions[index]!} />
                    )}
                    {/* TASK-3888: the author tab reads this to mark a side chat's rows, the live reply included. */}
                    <SideRowContext.Provider value={!!sideRows.sessions[livePrompt ? messages.indexOf(livePrompt) : index]}>
                    <MessageItem
                      scrollKey={scrollKeys[index]}
                      message={livePrompt ? { ...message, author: authorForInFlightMessage(livePrompt.id!) } : message}
                      streamState={messageStreamState}
                      presentationState={presentationState}
                      selectedBot={selectedBot}
                      selectedBotAuthor={selectedBotAuthor}
                      selectedUser={selectedUser}
                      livePrompt={livePrompt}
                      pendingTurn={!!livePrompt && inFlightUserMessageIds.has(livePrompt.id!)}
                      onHeight={livePrompt ? reportInFlightHeight : undefined}
                      onDelete={handleDeleteMessage}
                      onAbort={abort?.onAbort}
                      stopTurnId={abort?.stopTurnId}
                      onLinkToTask={handleLinkToTask}
                      onOpenLightbox={openLightbox}
                      interleaveCalls={interleaveCalls}
                      interrupts={message.replyToMessageId
                        ? interruptsBySourceMessageId[message.replyToMessageId]
                        : undefined}
                      renderInterrupt={renderInterrupt}
                      turnDurationMs={message.role === "assistant" && message.id ? turnDurations.get(message.id) : undefined}
                      liveQuota={index === latestAssistantIndex}
                      latestSpoken={!!message.id && message.id === latestSpoken}
                      latestSpokenId={livePrompt ? latestSpoken : undefined}
                    />
                    {compactionOutcome(message) && <CompactionChip state={compactionOutcome(message)!} />}
                    {messageAutoNewPercent(message) != null && <AutoNewChip percent={messageAutoNewPercent(message)!} />}
                    {/* Standalone tool row only for turns WITHOUT interleave
                        offsets (legacy/in-flight pre-offset). When offsets exist,
                        AssistantTurn renders the tools inline instead. */}
                    {message.role === "user" && !turnInterleaved && (
                      <AgentActivityRow
                        messageId={messageId}
                        calls={activityCalls}
                        pending={isMessageActive && activityCalls.some((call) => call.status === "pending")}
                        defaultCollapsed={!isMessageActive}
                      />
                    )}
                    {message.role === "user" && askCalls.length > 0 && (
                      <InlineQuestion calls={askCalls} selectedBot={selectedBot} />
                    )}
                    {/* Keep the newest active reply outside the virtualizer even
                        when an inter-bot message arrives after its prompt. Older
                        concurrent replies remain beside their own prompts. */}
                    {inFlight && (
                      <InFlightBubble
                        botId={selectedBot}
                        userMessageId={message.id}
                        promptTimestamp={message.timestamp}
                        scrollKey={scrollKeys[index]?.key}
                        author={inFlight.author}
                        isSelf={isMessageAuthorSelf(inFlight.author, selectedUser)}
                        palette={inFlight.palette}
                        calls={allActivityCalls}
                        interrupts={message.id ? interruptsBySourceMessageId[message.id] : undefined}
                        renderInterrupt={renderInterrupt}
                        pendingTurn={inFlightUserMessageIds.has(messageId)}
                        typingDots={false}
                        latestSpokenId={latestSpoken}
                      />
                    )}
                    </SideRowContext.Provider>
                  </div>
                );
              })}
            </div>
          )}

          {dreams.after.map((dream) => <DreamLine key={dream.id} dream={dream} />)}
          {/* TASK-3660: sends held for the next turn, below the running turn. */}
          {heldTail.length > 0 && (
            <div data-held-sends style={{ paddingTop: messages.length > 0 ? "22px" : 0 }}>
              {heldTail.map((message, i) => (
                <div key={message.id} data-msg-id={message.id}
                  style={{ paddingBottom: i === heldTail.length - 1 ? 0 : "22px" }}>
                  <MessageItem
                    message={message}
                    streamState={getMessageStreamState(streamPhases, message.id)}
                    presentationState={presentationState}
                    selectedBot={selectedBot}
                    selectedBotAuthor={selectedBotAuthor}
                    selectedUser={selectedUser}
                    onDelete={handleDeleteMessage}
                    onLinkToTask={handleLinkToTask}
                    onOpenLightbox={openLightbox}
                    renderInterrupt={renderInterrupt}
                  />
                </div>
              ))}
            </div>
          )}
          {sideRows.after.length > 0 && (
            <div data-side-chat-after>
              {sideRows.after.map((marker) => <SideChatRow key={`${marker.kind}:${marker.sessionId}`} marker={marker} />)}
            </div>
          )}

          {editorShown && livePresentation && (
            <QueuedMessageEditor
              edit={editorShown}
              author={livePresentation.author}
              palette={livePresentation.palette}
              isOutgoing={livePresentation.isOutgoing}
            />
          )}
          {inCallHere && livePresentation && (
            <CallLiveMessage
              botId={selectedBot}
              lastUser={lastUserMessage}
              author={livePresentation.author}
              palette={livePresentation.palette}
              isOutgoing={livePresentation.isOutgoing}
            />
          )}
          {/* TASK-3691: below the rows, so it adds at the bottom instead of pushing them. */}
          {activityError && (
            <div className="mx-auto max-w-2xl rounded-lg border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-caption text-amber-100/90">
              {activityError}
            </div>
          )}
          {callBarClearance > 0 && <div aria-hidden="true" data-call-bar-clearance style={{ height: callBarClearance }} />}
          {/* The wrapper's space-y gap leaves a margin under the row before this
              empty marker; the matching negative margin collapses it, so no
              blank band sits under the last row. Its own height then leaves one
              modest, fixed gap above the composer. A dock above the composer adds
              its own clearance (--chat-history-overlap in globals.css). */}
          <div ref={messagesEndRef} className="-mt-2 h-3 sm:-mt-3 sm:h-4" />
        </div>
      </div>
    </div>
    </ManualSpeakProvider></DeferredToolCards></ToolCardExpansionMemory>
  );
}

// NOT memoized — earlier `React.memo(MessageList)` broke prop propagation for
// the deep-link `highlightedMessageId` value: shallow compare reported "no
// change" for some prop combinations and skipped the re-render that would
// have lit the anchor's amber ring. The render cost is dominated by the
// virtualizer + per-row activity already, so dropping the memo wrapper is a
// net wash and unblocks the highlight path. Re-introduce only with a tight
// custom comparator that's verified against highlightedMessageId churn.
export default MessageList;
