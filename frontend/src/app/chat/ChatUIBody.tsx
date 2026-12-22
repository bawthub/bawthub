"use client";

import React, { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { type ToolActivityCall } from "./activity/agentActivity";
import { getPalette } from "./botColors";
import AuthorColorsRetry from "./AuthorColorsRetry";
import CommitPreviewDialog from "./changedFiles/CommitPreviewDialog";
import { useCommitPreview } from "./changedFiles/useCommitPreview";
import { useIdentityColorMapState } from "@/lib/useIdentityColors";
import { useChatStream, useChatStreamActions } from "./stream/ChatStreamContext";
import { useChatDialogState } from "./useChatDialogState";
import { useChatBotState } from "./useChatBotState";
import { useChatDraftSetter } from "./useChatUiStore";
import { useActiveBot } from "@/app/useSelectedBot";
import { AnchorModeProvider } from "./AnchorContext";
import { ChatPaneBotContext } from "./chatPaneBot";
import { useImageAttachments } from "./useImageAttachments";
import ChatDialogs from "./ChatDialogs";
import ImageDropOverlay from "./ImageDropOverlay";
import { useAppStore } from "../useAppStore";
import { useInjectUserPrefix, useShowChatTimeline } from "./chatPreferences";
import { useChatVoicePrefs } from "./voice/useChatVoicePrefs";
import { useToolActivityCatchUp } from "./useToolActivityCatchUp";
import { useResumeController } from "./stream/useResumeController";
import { useMirrorRef } from "./useMirrorRef";
import { useDismissComposerActions } from "./useDismissComposerActions";
import Composer from "./Composer";
import MessageList from "./MessageList";
import LiveTurnOverlays from "./LiveTurnOverlays";
import ChangedFilesDock from "./changedFiles/ChangedFilesDock";
import DockedQuestion from "./DockedQuestion";
import { usePendingQuestionsHydration } from "./usePendingQuestionsHydration";
import { usePendingApprovalsHydration } from "./usePendingApprovalsHydration";
import { useChatScrollLock } from "./viewport/useChatScrollLock";
import { useChatNavigation } from "./viewport/useChatNavigation";
import ChatNavigatorBar from "./viewport/ChatNavigatorBar";
import { useChatHistory } from "./history/useChatHistory";
import { useFollowLatest } from "./history/useFollowLatest";
import { useChatPaneNavigation } from "./history/usePaneAnchor";
import { useDeleteMessage } from "./history/useDeleteMessage";
import AnchorLandingCurtain from "./history/AnchorLandingCurtain";
import HistoryPrimingSpinner from "./history/HistoryPrimingSpinner";
import TimelineRail from "./timeline/TimelineRail";
import { useTouchDevice } from "./viewport/useTouchDevice";
import { useKeyboardInset } from "./viewport/useKeyboardInset";
import { usePendingAgentTurns } from "./turns/usePendingAgentTurns";
import { useAbortTurns } from "./turns/useAbortTurns";
import { useTurnComplete } from "./turns/useTurnComplete";
// TASK-705: task-binding concern lives in its own dir; ChatUI only mounts.
import { TaskBindingChip } from "./taskBinding/TaskBindingChip";
import { QueueHoldStrip } from "./QueueHoldStrip";
import { CallPaneLayer } from "./CallPaneLayer";
import { useAutoLinkBoundTask } from "./taskBinding/useAutoLinkBoundTask";
import { useLinkTaskModalStore } from "@/app/tasks/link/useLinkTaskModalStore";
import { useTaskBindingParam } from "./taskBinding/useTaskBindingParam";
import { useChatStreamSync } from "./stream/useChatStreamSync";
import { useChatSenders } from "./stream/useChatSenders";
import { useToolActivityFetch } from "./activity/useToolActivityFetch";
import { useActivityForMessage } from "./activity/useActivityForMessage";
import { useOrphanedActivityReKey } from "./activity/useOrphanedActivityReKey";
import { useBotBySlug } from "@/lib/useBots";
import { usePublishDisplayedThread } from "./threads/usePublishDisplayedThread";
import { useEarlierSession } from "./threads/useEarlierSession";
import { EarlierSessionStrip } from "./EarlierSessionStrip";
import { ForkProvider, useForkAction } from "./threads/forkThread";
import { ThreadNotices, usePrivateThreadEnd } from "./threads/ThreadNotices";
import { chatBotMeta } from "./botMeta";
import { messageAuthorFromBotProfile } from "./messageAuthor";
import { useViewerAuthorState } from "./useViewerAuthor";
import { useTurnActive } from "./turns/useTurnActive";

export interface ChatUIProps {
  initialBotId?: string;
  user?: string;
  /** When set, this instance is pinned to this bot (split-view secondary pane)
   *  instead of reading the active bot from the URL. */
  botId?: string;
  /** False for the non-owning split pane: skip the viewport-fixed overlays that
   *  would collide with the other pane. Marks the LEFT pane (which owns those
   *  overlays). Defaults true (normal single-pane chat). NOTE: this no longer
   *  gates the `?message=` deep-link anchor — that follows the URL bot instead
   *  (a pinned split can put the URL bot in the RIGHT pane). */
  isPrimary?: boolean;
}

// History page-size constants moved to history/useChatHistory.ts (TASK-193 phase 5).
// Per-bot store selectors moved to useChatBotState.ts (TASK-193 phase 7).
// MessageItem moved to MessageList.tsx (TASK-232).
// fetchTurnLogsWithFallback moved to ./turnLogs.ts (TASK-233).
// History normalization + turn-log mapping + optimistic-ID reconciliation
// moved to ./history/ (TASK-193 phase 1).

// ---- ChatUI ---------------------------------------------------------------

export const ChatUIBody: React.FC<ChatUIProps> = ({ botId }) => {
  const { colorMap, paletteReady, paletteFailed, retryPalette } = useIdentityColorMapState();
  const chatStream = useChatStream(), chatStreamActions = useChatStreamActions();
  const chatStreamRef = useMirrorRef(chatStream);
  // URL is the source of truth for the PRIMARY pane. `useActiveBot` returns the
  // slug from `/chat/[bot]` when present, else the saved pref. A split-view
  // SECONDARY pane passes an explicit `botId` prop, pinning this instance to
  // that bot WITHOUT touching the URL or global selection — so it can't race
  // BotFromRoute or the back button. useActiveBot() is still called
  // unconditionally (hook rules); the prop just overrides its result.
  const routeBot = useActiveBot() ?? "";
  const selectedBot = botId || routeBot;
  const selectedUser = useAppStore((s) => s.selectedUser);
  const [showTimeline] = useShowChatTimeline();

  // Hydrate any AskUserQuestion pauses for the active bot on mount and on
  // bot switch.  Reconciles state for hard refresh / deep link / freshly
  // opened tab that missed the live SSE event.  Cheap (one fetch per bot
  // change); revalidation happens via the live unified-stream events.
  usePendingQuestionsHydration(selectedBot, selectedUser || null);
  // TASK-705: shared LinkToTaskModal state — the "Link to task" turn action
  // in UserMessage sets this via useLinkTaskModalStore.getState().openLinkTurn.
  const linkTurnParams = useLinkTaskModalStore((s) => s.linkTurn);
  const closeLinkTurn = useLinkTaskModalStore((s) => s.close);
  // TASK-305: same cold-start reconcile for open approval-gated tool requests
  // so a refresh/deep-link/new tab still renders the inline Approve/Deny card.
  usePendingApprovalsHydration(selectedBot);

  // ---- Zustand store (per-bot messages + activity) ----
  // Individual selectors (only re-render when the specific slice changes)
  // moved to useChatBotState.ts (TASK-193 phase 7).
  // (messagesRef mirror moved into stream/useChatStreamSync.ts, phase 6.)
  const {
    messages, activityByMessageId, hasMore, oldestTimestamp,
    hasMoreNewer, activeStreamingMessageId, sseStatus, pendingToolCalls,
  } = useChatBotState(selectedBot);
  // (An activityByMessageIdRef mirror existed here pre-decomposition; its
  // consumers all moved out in phases 4-6, leaving it dead — removed.)

  // URL anchors preserve back/forward; pinned panes keep scoped local anchors.
  const { selectedThread, anchorMessageId, navigateToMessage, clearAnchor } = useChatPaneNavigation({
    botId: selectedBot, routeBot, userId: selectedUser,
  });
  const earlierSession = useEarlierSession({
    botId: selectedBot, userId: selectedUser || null, sessionId: selectedThread, messages,
  });
  // One pane-scoped binding drives the chip, dialog suggestion, and send snapshot.
  const taskBinding = useTaskBindingParam({ botId: selectedBot, sessionId: selectedThread });
  const privateThread = usePrivateThreadEnd(selectedBot, selectedUser || null, selectedThread ?? null);
  const activeTaskBinding = taskBinding.taskRef;
  useAutoLinkBoundTask({ selectedBot, sessionId: selectedThread, taskRef: activeTaskBinding });
  // TASK-709: ChatUI owns the (bot, session) derivation; the hook publishes it
  // for out-of-React SSE handlers and clears the thread's unread badge.
  usePublishDisplayedThread(selectedBot, selectedThread);
  // Anchor-landing curtain + highlight-ring state moved into
  // history/useChatHistory.ts (TASK-193 phase 5) — only the history loaders
  // write them; ChatUI reads them from the hook's return below.

  // ---- Local UI state (not per-bot) ----
  // Lightbox + prompt/persona dialogs, all with stable openers (useChatDialogState.ts).
  const {
    lightbox, openLightbox, closeLightbox,
    systemPromptEditorOpen, setSystemPromptEditorOpen, openSystemPromptEditor,
    personaSwitcherOpen, setPersonaSwitcherOpen, openPersonaSwitcher,
  } = useChatDialogState();
  // Composer draft text lives in the chat-UI store and is SUBSCRIBED to in
  // Composer.tsx, not here — the draft changes per keystroke, and a ChatUI
  // subscription re-renders the entire chat tree per character (~1.3s INP).
  // ChatUI only ever clears it (setter, no subscription) and reads it
  // point-in-time inside handleSend via getChatDraft().
  const setInputValue = useChatDraftSetter(selectedBot);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  // isLoadingHistory / isLoadingOlder / historyPrimed moved into
  // history/useChatHistory.ts (TASK-193 phase 5).
  const isTouchDevice = useTouchDevice();
  const [composerActionsOpen, setComposerActionsOpen] = useState(false);
  const [chatDebugOn, setChatDebugOn] = useState(() => {
    try { return typeof window !== "undefined" && localStorage.getItem("debug:chat") === "1"; } catch { return false; }
  });
  const [pendingActivityByMessageId, setPendingActivityByMessageId] = useState<Record<string, ToolActivityCall[]>>({});
  // (pendingActivityByMessageId ref mirror moved into turns/useTurnComplete.ts, phase 6.)
  const [isComposerFocused, setIsComposerFocused] = useState(false);
  // Account preference: when true, llm-bawt prepends `chat.agent_user_prefix`
  // to every user message for agent bots (the backend gates on model type).
  // The fallback is the shipped product default.
  const [injectUserPrefix, setInjectUserPrefix] = useInjectUserPrefix();
  // TASK-2428: "Speak responses" on for this bot means its requests carry
  // tts_mode, agent bots included, so llm-bawt asks for speak-friendly prose
  // (chat.tts_output_instructions). It replaces the separate TTS-prefix toggle.
  const { enabled: ttsMode } = useChatVoicePrefs(selectedBot);

  // Image attachments — keyed by `selectedBot` so attaching an image to codex
  // does not show on snark after a bot switch.
  const imageAttach = useImageAttachments(selectedBot, { allowFiles: true });
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Bot metadata from shared react-query cache (no extra fetch). Continuity /
  // history_scope are self-contained in StatusActionsPopover now (TASK-493), so
  // ChatUI no longer threads include_summaries through the send path.
  const { bot: selectedBotData, isLoading: botPending, initialLookupFailed: botFailed, invalidateBots } = useBotBySlug(selectedBot);
  const { botName, botColor, isAgentBot } = chatBotMeta(selectedBotData);
  const forkAction = useForkAction(selectedBot, selectedUser || null, selectedBotData?.agent_backend);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const statusPopupRef = useRef<HTMLDivElement>(null);
  const composerActionsRef = useRef<HTMLDivElement>(null);
  const bottomStackRef = useRef<HTMLDivElement>(null);
  const [bottomStackHeight, setBottomStackHeight] = useState(0);
  // TASK-1101: a live turn lets collapsing tool cards leave follow room.
  const turnActive = useTurnActive(selectedBot, { isLoading, isStreaming, pendingToolCalls });
  const scrollLock = useChatScrollLock({ scrollContainerRef, botId: selectedBot, liveTurn: turnActive });
  const {
    isLocked: isScrollLocked,
    showScrollButton,
    snapshotRef: scrollSnapshotRef,
    handleScroll,
    noteUserScrollIntent,
    followBottom,
    pinIfFollowing,
    unlockAndFollow,
    lock: lockScroll,
    updateFromGeometry: updateScrollGeometry,
    setScrollSuspended,
    // The synchronous, in-phase anchor restore. MessageList drives it from a
    // useLayoutEffect keyed to the virtualizer's getTotalSize(), so locked /
    // following position holding lands in the SAME commit that repositions the
    // rows — before paint. This replaces the deferred ResizeObserver as the
    // primary corrector (the RO is now a backstop). The virtualizer's own JS
    // scroll compensation stays disabled (shouldAdjust... → false), so there is
    // still exactly one scrollTop-writing path.
    restoreLockedAnchor,
  } = scrollLock;
  const isStreamingRef = useMirrorRef(isStreaming);
  const isLoadingRef = useMirrorRef(isLoading);

  // Track bottom-stack height so scroll controls dock above the input bar
  useEffect(() => {
    const el = bottomStackRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setBottomStackHeight(Math.round(entry.contentRect.height));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Resume-poll FSM (interval handle, bot-being-polled, tracked turn IDs)
  // PLUS the single-turn resume marker (resumeTurnIdRef in the original)
  // are consolidated inside useResumeController.  The controller is set
  // up after getPendingTurns and isAgentBotRef are declared, below.
  // When true, suppress the resume check in loadRecentHistory so abort cleanup doesn't re-enter streaming.
  const suppressResumeRef = useRef(false);
  // Buffer turn_complete events that arrive via SSE before resume refs are set.
  // loadRecentHistory drains this buffer after setting refs so no events are lost.
  const bufferedTurnCompleteRef = useRef<import("./useUnifiedEventStream").TurnCompleteEvent[]>([]);
  // Agent multi-message: per-bot pending turn tracking moved to
  // turns/usePendingAgentTurns.ts (TASK-193 phase 3). Rule stands: call
  // bumpPendingTurns() after EVERY mutation of a pending-turns map.
  const {
    getPendingTurns,
    bumpPendingTurns,
    deletePendingTurn,
    clearPendingTurns,
    selectedBotPendingTurns,
  } = usePendingAgentTurns(selectedBot);
  // Refs for selectedBot/isAgentBot so SSE callbacks can filter without
  // going stale (mirror semantics — see useMirrorRef.ts).
  const selectedBotRef = useMirrorRef(selectedBot);
  const isAgentBotRef = useMirrorRef(isAgentBot);
  // (lastLoadedScopeKeyRef moved into history/useChatHistory.ts, phase 5.)
  // Per-bot timestamp of last background sync to avoid redundant fetches.
  const lastBackgroundSyncRef = useRef<Record<string, number>>({});

  // Optimistic local-user-* → persisted-id re-keying (useReconcileOptimistic
  // Activity) was DELETED in EPIC TASK-217 / P3: message ids are now canonical
  // UUIDs from birth, so the optimistic→server id swap it healed never happens.

  // (Resume-poll unmount cleanup is handled inside useResumeController.)

  // Composer-actions popup click-outside + Escape dismissal moved to
  // useDismissComposerActions.ts (TASK-193 phase 7).
  useDismissComposerActions(composerActionsOpen, composerActionsRef, setComposerActionsOpen);

  // Tool-activity fetch + live catch-up moved to
  // activity/useToolActivityFetch.ts (TASK-193 phase 4).
  const { fetchToolActivity, catchUpLiveToolActivity, isLoadingActivity, activityError } =
    useToolActivityFetch({ selectedBot, selectedUser, isAgentBotRef, getPendingTurns });

  // Resume-poll FSM controller — replaces the four refs and 11 scattered
  // cleanup sites in the original ChatUI.  See useResumeController.ts.
  const resumeController = useResumeController({
    getIsAgentBot: () => isAgentBotRef.current,
    getPendingTurnsForBot: getPendingTurns,
    fetchToolActivity,
  });

  // Durability safety net: SSE is best-effort over browser/proxy transports.
  // While an agent turn is active, reconcile from persisted tool-call records
  // so UI state survives EventSource HTTP/2 errors, Fast Refresh
  // interruptions, or proxy drops.  Extracted to useToolActivityCatchUp so
  // the effect's dep array shrinks from 7 → 3 values (the original tore
  // down + rebuilt its setInterval on every isStreaming/isLoading flip).
  useToolActivityCatchUp({
    selectedBot,
    isAgentBot,
    isStreaming,
    isLoading,
    pendingTurnsCount: selectedBotPendingTurns.size,
    catchUp: catchUpLiveToolActivity,
  });

  // SSE turn_complete handling (single-turn resume + multi-turn agent flows)
  // moved to turns/useTurnComplete.ts (TASK-193 phase 6).
  useTurnComplete({
    selectedUser,
    pendingActivityByMessageId,
    selectedBotRef,
    isAgentBotRef,
    isStreamingRef,
    isLoadingRef,
    bufferedTurnCompleteRef,
    lastBackgroundSyncRef,
    chatStreamRef,
    resumeController,
    getPendingTurns,
    deletePendingTurn,
    clearPendingTurns,
    bumpPendingTurns,
    fetchToolActivity,
    setIsStreaming,
    setIsLoading,
    setPendingActivityByMessageId,
    followBottom,
  });

  // loadRecentHistory (tail load + turn-log backfill + resume scan) moved to
  // history/useChatHistory.ts (TASK-193 phase 5) -- hook call below, after
  // selectedBotStreams provides anyBotStreamActive.

  // Only re-run this effect when the selected bot's stream changes, not
  // when any bot's stream updates (chatStream.streams is a new object ref
  // on every update for any bot).
  // For agent bots, multiple concurrent streams may exist (keyed by userMessageId).
  // For non-agent bots, at most one stream exists (keyed by botId).
  const selectedBotStreams = useMemo(() => Object.values(chatStream.streams).filter((s) => s.botId === selectedBot), [chatStream.streams, selectedBot]);
  const anyBotStreamActive = selectedBotStreams.some((s) => s.status === "streaming");

  // History loading -- the four loaders + the bot/user scope-change effect +
  // anchor-landing/highlight state moved to history/useChatHistory.ts
  // (TASK-193 phase 5).
  const {
    loadRecentHistory,
    loadOlderMessages,
    loadNewerMessages,
    cancelHistoryRequests,
    isLoadingHistory,
    isLoadingOlder,
    historyPrimed,
    highlightedMessageId,
    anchorLandingId,
    handleAnchorReady,
  } = useChatHistory({
    selectedBot,
    selectedUser,
    sessionId: selectedThread,
    anchorMessageId,
    anyBotStreamActive,
    getPendingTurns,
    bumpPendingTurns,
    clearPendingTurns,
    resumeController,
    fetchToolActivity,
    suppressResumeRef,
    isAgentBotRef,
    chatStreamRef,
    bufferedTurnCompleteRef,
    lastBackgroundSyncRef,
    setPendingActivityByMessageId,
    setIsStreaming,
    setIsLoading,
    scrollContainerRef,
    unlockAndFollow,
    followBottom,
    lockScroll,
    updateScrollGeometry,
    setScrollSuspended,
  });
  const followLatest = useFollowLatest({ anchorMessageId, hasMoreNewer, unlockAndFollow, loadRecentHistory, cancelHistoryRequests, clearAnchor });
  // Prompt navigation (TASK-1635): pages through the shared history loaders
  // when the next prompt lies outside the loaded window.
  const suspendScrollForPromptJump = useCallback(() => setScrollSuspended(true), [setScrollSuspended]);
  const {
    promptCount,
    canGoPrevious,
    canGoNext,
    canPagePrevious,
    canPageNext,
    goPrevious,
    goNext,
    seekingDirection: promptSeekingDirection,
    failedDirection: promptFailedDirection,
    promptJumpRequest,
    clearPromptJumpRequest,
    mode: navigationMode, modeReady: navigationModeReady, changeMode: changeNavigationMode, followLatestNow,
    goPage, pageSeeking, pageFailed,
  } = useChatNavigation({
    botId: selectedBot,
    sessionId: selectedThread,
    scrollLock, followLatest, isScrollLocked,
    messages,
    scrollContainerRef,
    hasMore,
    hasMoreNewer,
    loadOlderMessages,
    loadNewerMessages,
    onBeforeJump: suspendScrollForPromptJump,
  });
  const handlePromptJumpSettled = useCallback(() => {
    setScrollSuspended(false);
    lockScroll();
    clearPromptJumpRequest();
  }, [setScrollSuspended, lockScroll, clearPromptJumpRequest]);

  useEffect(() => {
    const onBotsUpdated = () => invalidateBots();
    window.addEventListener("app:bots-updated", onBotsUpdated);
    return () => window.removeEventListener("app:bots-updated", onBotsUpdated);
  }, [invalidateBots]);

  // (textarea change handling, auto-resize, and the height-reset effect
  // moved into Composer.tsx with the draft subscription — keystrokes must
  // not touch this component.)

  // loadOlderMessages / loadNewerMessages / loadHistoryAroundMessage and
  // their forward-decl refs moved to history/useChatHistory.ts (phase 5).

  const compactComposer = isTouchDevice;
  const messageBottomInset = isTouchDevice && isComposerFocused ? 14 : 8;

  // TASK-280: auto-follow (bottom pin) AND locked-mode hold are both owned by
  // the single scroll controller's ResizeObserver inside useChatScrollLock.
  // The separate useAutoFollow hook (a second scrollTop writer that fought the
  // controller at the bottom) and viewport/lockedScrollCompensation are gone.

  // Active-stream bottom pin. While a turn is streaming, the in-flight bubble
  // grows inside an absolutely-positioned virtual row; the row overflows the
  // same frame (scrollHeight jumps) but the virtualizer's measureElement RO —
  // and therefore getTotalSize(), the scroll-lock RO, and MessageList's
  // getTotalSize-keyed layout effect — all lag one frame. That gap is the
  // per-chunk "stall then jump" while following (measured via a per-frame
  // scrollTop capture). A single rAF loop that pins straight to scrollHeight
  // closes it: scrollHeight is current at the overflow frame, so following stays
  // glued to the bottom with no lag. pinIfFollowing no-ops when locked or during
  // a user gesture, so it never blocks scrolling up to read. Runs ONLY while
  // streaming, so there's no idle rAF churn.
  useEffect(() => {
    if (!isStreaming) return;
    let raf = 0;
    const loop = () => {
      pinIfFollowing();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [isStreaming, pinIfFollowing]);

  // On-screen-keyboard tracking + nav-gap reclaim moved to
  // viewport/useKeyboardInset.ts (TASK-193 phase 2). The inset value is
  // consumed internally (re-follow on keyboard open); nothing here reads it.
  useKeyboardInset({
    isComposerFocused,
    textareaRef,
    followBottom,
    scrollSnapshotRef,
    isTouchDevice,
  });

  // (the "followBottom while typing on touch" effect moved into Composer's
  // change handler — see the onUserTyping prop.)

  // Identity-stable per-bucket activity merge moved to
  // activity/useActivityForMessage.ts (TASK-193 phase 4) — its prev-ref
  // bucket reuse is load-bearing for AgentActivityRow.memo (history-flash fix).
  const activityForMessage = useActivityForMessage(activityByMessageId, pendingActivityByMessageId);

  // Orphaned turn-id → message-id re-keying moved to
  // activity/useOrphanedActivityReKey.ts (TASK-193 phase 4).
  useOrphanedActivityReKey({
    selectedBot,
    messages,
    activityByMessageId,
    activeStreamingMessageId,
  });


  // ChatStreamContext -> store projection (user/assistant upserts, error
  // bubbles, pending-activity sync, all-streams-finished completion path)
  // moved to stream/useChatStreamSync.ts (TASK-193 phase 6).
  useChatStreamSync({
    selectedBot,
    selectedUser,
    selectedBotStreams,
    chatStream,
    messages,
    loadRecentHistory,
    getPendingTurns,
    bumpPendingTurns,
    isAgentBotRef,
    resumeController,
    setIsStreaming,
    setIsLoading,
    setPendingActivityByMessageId,
    followBottom,
  });

  // Message delete (optimistic removal + DELETE fetch) moved to
  // history/useDeleteMessage.ts (TASK-193 phase 7).
  const handleDeleteMessage = useDeleteMessage(selectedBot);

  // Turn abort handlers moved to turns/useAbortTurns.ts (TASK-193 phase 3).
  const { handleAbortTurn, handleAbortAgent } =
    useAbortTurns({
      selectedBot,
      selectedUser,
      sessionId: selectedThread,
      chatStream: chatStreamActions,
      getPendingTurns,
      resumeController,
      setComposerActionsOpen,
    });

  const selectedBotAuthor = useMemo(() => messageAuthorFromBotProfile(selectedBot, selectedBotData), [selectedBot, selectedBotData]);
  const { viewerAuthor, viewerPending, viewerFailed, retryViewer } = useViewerAuthorState(selectedUser);
  const authorLookups = useMemo(() => ({ paletteReady, paletteFailed, viewerAuthor, viewerPending, viewerFailed, botPending, botFailed }), [paletteReady, paletteFailed, viewerAuthor, viewerPending, viewerFailed, botPending, botFailed]);

  const { send: handleSend, sendContinuous: handleSendContinuous, executeCommitChangedFiles, acknowledgeChangedFiles, submitMode, resumeTurn: handleResumeTurn } = useChatSenders({
    selectedBot, selectedUser, sessionId: selectedThread, agentBackend: selectedBotData?.agent_backend,
    steerCapabilities: selectedBotData?.steer_capabilities,
    isAgentBot, injectUserPrefix, ttsMode, isTouchDevice, viewerAuthor, botAuthor: selectedBotAuthor,
    imageAttach, chatStream, resumeController, setInputValue, setIsLoading, unlockAndFollow, textareaRef,
  });
  const commitPreview = useCommitPreview({ execute: executeCommitChangedFiles, acknowledge: acknowledgeChangedFiles });
  // Stable handlers: Composer is memoized and must not re-render per streamed token (TASK-1339).
  const handleNewThread = useCallback(() => void handleSendContinuous("/new"), [handleSendContinuous]),
    onComposerFocus = useCallback(() => followBottom({ settle: true }), [followBottom]),
    botPalette = useMemo(() => getPalette(colorMap, botColor), [colorMap, botColor]);


  return (
    <ChatPaneBotContext.Provider value={selectedBot || null}><ForkProvider value={forkAction}>
    <div
      className="chat-history-pane relative flex h-full min-h-0 flex-col overflow-hidden"
      style={{ height: "100%", "--chat-bottom-stack-height": `${bottomStackHeight}px` } as React.CSSProperties}
      onDragEnter={imageAttach.handleDragEnter}
      onDragLeave={imageAttach.handleDragLeave}
      onDragOver={imageAttach.handleDragOver}
      onDrop={imageAttach.handleDrop}
    >
      <ChatDialogs
        lightbox={lightbox} closeLightbox={closeLightbox}
        linkTurnParams={linkTurnParams} activeTaskBinding={activeTaskBinding} closeLinkTurn={closeLinkTurn}
        systemPromptEditorOpen={systemPromptEditorOpen} setSystemPromptEditorOpen={setSystemPromptEditorOpen}
        personaSwitcherOpen={personaSwitcherOpen} setPersonaSwitcherOpen={setPersonaSwitcherOpen}
        selectedBot={selectedBot} botName={botName} isAgentBot={isAgentBot}
        onBotsChanged={() => { invalidateBots(); window.dispatchEvent(new CustomEvent("app:bots-updated")); }}
        onPersonaSwitched={() => { void loadRecentHistory(false); }} />

      <ImageDropOverlay visible={imageAttach.isDragging} />

      {/* Loading indicator while history loads — extracted to
          history/HistoryPrimingSpinner.tsx (TASK-193 phase 7). */}
      <HistoryPrimingSpinner visible={!historyPrimed} />

      <LiveTurnOverlays botId={selectedBot} botName={botName} botAvatar={selectedBotData?.avatar} botAvatarRender={selectedBotData?.avatar_render} botPalette={botPalette} sessionId={selectedThread} messages={messages} onStopTurn={handleAbortTurn} onResumeTurn={handleResumeTurn} bottomOffset={bottomStackHeight} away={showScrollButton} />

      {/* Messages Area — extracted to MessageList.tsx (TASK-232). */}
      <AnchorModeProvider anchorMode={!!anchorMessageId}>
      {/* Deep-link landing curtain — extracted to
          history/AnchorLandingCurtain.tsx (TASK-193 phase 7). */}
      <AnchorLandingCurtain visible={anchorLandingId !== null} />
      <MessageList
        messages={messages}
        activityForMessage={activityForMessage}
        selectedBotPendingTurns={selectedBotPendingTurns}
        hasMore={hasMore}
        oldestTimestamp={oldestTimestamp}
        isStreaming={isStreaming}
        isLoading={isLoading}
        isLoadingHistory={isLoadingHistory}
        isLoadingOlder={isLoadingOlder}
        isLoadingActivity={isLoadingActivity}
        historyPrimed={historyPrimed}
        activityError={activityError}
        activeStreamingMessageId={activeStreamingMessageId}
        selectedBot={selectedBot}
        selectedBotAuthor={selectedBotAuthor}
        selectedUser={selectedUser}
        colorMap={colorMap} authorLookups={authorLookups}
        isAgentBot={isAgentBot}
        messageBottomInset={messageBottomInset}
        scrollContainerRef={scrollContainerRef}
        messagesEndRef={messagesEndRef}
        chatStream={chatStream}
        handleScroll={handleScroll}
        restoreLockedAnchor={restoreLockedAnchor}
        handleUserScrollIntent={noteUserScrollIntent}
        loadOlderMessages={loadOlderMessages}
        hasMoreNewer={hasMoreNewer}
        loadNewerMessages={loadNewerMessages}
        anchorMessageId={anchorMessageId}
        highlightedMessageId={highlightedMessageId}
        onAnchorReady={handleAnchorReady}
        promptJumpRequest={promptJumpRequest}
        onPromptJumpSettled={handlePromptJumpSettled}
        handleDeleteMessage={handleDeleteMessage}
        handleAbortTurn={handleAbortTurn}
        handleAbortAgent={handleAbortAgent}
        setIsStreaming={setIsStreaming}
        setIsLoading={setIsLoading}
        openLightbox={openLightbox} sessionId={selectedThread}
      />
      </AnchorModeProvider>

      {/* Each pane uses its own anchor adapter and the existing history loader. */}
      {showTimeline && <TimelineRail botId={selectedBot} userId={selectedUser} sessionId={selectedThread} messages={messages} scrollContainerRef={scrollContainerRef}
        accent={botPalette.hex} bottomOffset={bottomStackHeight} onJumpToMessage={navigateToMessage} onJumpToLive={followLatestNow} />}

      <CommitPreviewDialog
        state={commitPreview.state}
        onConfirm={(prompt) => void commitPreview.confirm(prompt)}
        onCancel={commitPreview.cancel}
      />

      <CallPaneLayer bottomOffset={bottomStackHeight} botId={selectedBot} />{/* TASK-3047: avatar dock and dropped words, out of layout */}

      <div ref={bottomStackRef} data-chat-bottom-stack="true" className="shrink-0">
        {/* Docked AskUserQuestion picker — pinned just above the composer so a
            live question stays on screen even as the agent streams follow-up
            text in the same turn. Renders nothing when no question is awaiting.
            The read-only "asked" record still appears inline in the transcript
            (InlineQuestion.tsx). */}
        <DockedQuestion botId={selectedBot} />

        {/* TASK-705: visible task-binding chip above the composer. Renders
            null unless the URL carries `?task=TASK-N`, so the pane is byte-
            identical to pre-TASK-705 chat when no binding is active. */}
        <TaskBindingChip binding={taskBinding} />

        {/* TASK-1327: "N queued · Resume · Cancel all" after a user Stop; null otherwise. */}
        <QueueHoldStrip botId={selectedBot} isAgentBot={isAgentBot} />
        <AuthorColorsRetry retries={[...(paletteFailed ? [retryPalette] : []), ...(viewerFailed ? [retryViewer] : []), ...(botFailed ? [invalidateBots] : [])]} />

        {/* Input Bar — extracted to Composer.tsx (TASK-232). The draft text
            is subscribed to INSIDE Composer (INP: keystrokes must not
            re-render ChatUI); isComposerFocused / composerActionsOpen stay
            here for the scroll-glue effects and click-outside listener. */}
        <Composer
          selectedBot={selectedBot}
          selectedUser={selectedUser} sessionId={selectedThread}
          navigation={<>
          {/* TASK-3775: one bar, one place: changed files at the latest message, history controls away from it. */}
          <ChangedFilesDock botId={selectedBot} userId={selectedUser} sessionId={selectedThread} messages={messages} onCommit={commitPreview.requestCommit} replying={turnActive} away={showScrollButton} />
          <ChatNavigatorBar
            showLatest={showScrollButton}
            isLocked={isScrollLocked}
            onLatest={followLatestNow}
            // TASK-2488: step controls wait for the saved step size, so they
            // never paint the default and then switch. Latest shows regardless.
            navigationEnabled={navigationModeReady && (promptCount > 1 || hasMore || hasMoreNewer)}
            mode={navigationMode}
            onModeChange={changeNavigationMode}
            canGoPrevious={navigationMode === "page" ? canPagePrevious : canGoPrevious}
            canGoNext={navigationMode === "page" ? canPageNext : canGoNext}
            onPrevious={navigationMode === "page" ? () => goPage("previous") : goPrevious}
            onNext={navigationMode === "page" ? () => goPage("next") : goNext}
            seekingDirection={navigationMode === "page" ? pageSeeking : promptSeekingDirection}
            failedDirection={navigationMode === "page" ? pageFailed : promptFailedDirection}
            scrollContainerRef={scrollContainerRef}
          /></>}
          sessionContext={<><ThreadNotices botId={selectedBot} userId={selectedUser || null} threadId={selectedThread ?? null} />{privateThread ? null : <EarlierSessionStrip botId={selectedBot} context={earlierSession.context} onDismiss={earlierSession.dismiss} />}</>}
          botColor={botColor}
          isTouchDevice={isTouchDevice}
          compactComposer={compactComposer}
          isLoading={isLoading}
          isStreaming={isStreaming}
          isLoadingHistory={isLoadingHistory}
          pendingToolCalls={pendingToolCalls}
          sseStatus={sseStatus}
          messages={messages}
          injectUserPrefix={injectUserPrefix}
          setInjectUserPrefix={setInjectUserPrefix}
          isAgentBot={isAgentBot}
          chatDebugOn={chatDebugOn}
          setChatDebugOn={setChatDebugOn}
          setIsComposerFocused={setIsComposerFocused}
          onComposerFocus={onComposerFocus}
          onUserTyping={followBottom}
          textareaRef={textareaRef}
          fileInputRef={fileInputRef}
          composerActionsRef={composerActionsRef}
          statusPopupRef={statusPopupRef}
          imageAttach={imageAttach}
          composerActionsOpen={composerActionsOpen}
          setComposerActionsOpen={setComposerActionsOpen}
          handleSend={handleSend}
          submitMode={submitMode}
          onNewThread={handleNewThread}
          handleAbortAgent={handleAbortAgent}
          loadRecentHistory={loadRecentHistory}
          openSystemPromptEditor={openSystemPromptEditor}
          openPersonaSwitcher={openPersonaSwitcher}
          hasActivePersona={!!selectedBotData?.prompt_override_id}
        />
      </div>
    </div></ForkProvider></ChatPaneBotContext.Provider>
  );
};
