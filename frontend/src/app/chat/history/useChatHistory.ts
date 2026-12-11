/**
 * Chat history loading — the four loaders (recent tail, older page, newer
 * page, around-anchor window) plus the bot/user scope-change effect that
 * decides which one runs on mount/switch.  These move together as one unit:
 * the loaders share pagination + loading state, the scope effect dispatches
 * into them via forward-declared refs, and loadRecentHistory owns the resume
 * scan that re-attaches in-flight agent turns after a hard refresh.
 *
 * Also owns the deep-link anchor-landing state (curtain + highlight ring)
 * because only the scope effect and loadHistoryAroundMessage write it.
 *
 * Extracted verbatim from ChatUI.tsx (TASK-193 phase 5).  The only deltas
 * are exhaustive-deps completions with identity-stable values (refs, state
 * setters, the useMemo([])-stable resume controller).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { HistoryRequestOwner } from "./historyRequestOwner";
import { useHistoryPagination } from "./useHistoryPagination";
import { useRestartHistoryRecovery } from "./useRestartHistoryRecovery";
import { useLongGapHistoryRebase } from "./useLongGapHistoryRebase";
import { useAnchorCurtainLifecycle } from "./useAnchorCurtainLifecycle";
import { oldestForPage, resolveRecentHistory } from "./rebaseRecentTail";
import { useChatStore, type Message } from "../useChatStore";
import { messageTimestampToEpochSeconds } from "../chatTimestamps";
import { normalizeHistoryPayload, parseHistoryScope } from "./normalize";
import { refreshHistoryAuthorPresentations } from "./refreshAuthorPresentations";
import { runResumeScan } from "./resumeScan";
import { backfillFromTurnLogs } from "./turnLogBackfill";
import { HISTORY_PAGE_SIZE, HISTORY_INITIAL_MAX_MESSAGES } from "./constants";
import type { ResumeController } from "../stream/useResumeController";
import type { TurnCompleteEvent } from "../useUnifiedEventStream";
import type { ChatStreamContextValue } from "../stream/ChatStreamContext";
import type { ChatScrollMode } from "../viewport/useChatScrollLock";
import type { HistoryPageOutcome } from "../viewport/promptSeek";
import type { ToolActivityCall } from "../activity/agentActivity";
import { hydrateOrdinaryQueuedDeliveries } from "../turns/hydrateOrdinaryQueuedDeliveries";
import { useOrdinaryQueuedDeliveries } from "../turns/ordinaryQueuedDeliveries";
import { chatTrace } from "../chatDebug";

const BACKGROUND_SYNC_COOLDOWN_MS = 30_000;

export interface UseChatHistoryArgs {
  selectedBot: string;
  selectedUser: string;
  /** Selected thread (session) id from `/chat/[bot]/[thread]`, or null for
   *  the continuous default (TASK-254). When set, history loads scope to
   *  that thread via the explicit `session_id` request path (TASK-251);
   *  when null, behavior is byte-identical to the pre-threads chat. */
  sessionId: string | null;
  /** Deep-link anchor from `?message=<id>` (null when landing at the tail). */
  anchorMessageId: string | null;
  /** True when any HTTP stream for the selected bot is mid-flight. */
  anyBotStreamActive: boolean;
  // Pending-turn tracking (turns/usePendingAgentTurns).
  getPendingTurns: (botId: string) => Map<string, string>;
  bumpPendingTurns: () => void;
  clearPendingTurns: (botId: string) => void;
  resumeController: ResumeController;
  fetchToolActivity: (
    historyMessages: Message[],
    includeUserFilter?: boolean,
    incremental?: boolean,
    extraMessageIds?: string[],
    isCurrent?: () => boolean,
  ) => Promise<void>;
  // Ref mirrors owned by ChatUI (shared with the SSE turn-complete handler).
  suppressResumeRef: RefObject<boolean>;
  isAgentBotRef: RefObject<boolean>;
  chatStreamRef: RefObject<ChatStreamContextValue>;
  bufferedTurnCompleteRef: RefObject<TurnCompleteEvent[]>;
  lastBackgroundSyncRef: RefObject<Record<string, number>>;
  // ChatUI-owned state setters.
  setPendingActivityByMessageId: (value: Record<string, ToolActivityCall[]>) => void;
  setIsStreaming: (value: boolean) => void;
  setIsLoading: (value: boolean) => void;
  setLastAnimation: (value: string | null) => void;
  // Scroll plumbing (useChatScrollLock).
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  unlockAndFollow: (options?: { settle?: boolean }) => void;
  followBottom: (options?: { settle?: boolean }) => void;
  lockScroll: () => void;
  updateScrollGeometry: (mode?: ChatScrollMode) => void;
  /** Suspend/resume the scroll controller while the deep-link anchor landing
   *  drives scroll itself (its multi-frame scrollToIndex settle loop must not
   *  be fought by the controller's ResizeObserver hold). */
  setScrollSuspended: (suspended: boolean) => void;
}

export interface ChatHistoryApi {
  loadRecentHistory: (showLoading?: boolean, opts?: { authoritativeTail?: boolean; underLiveStream?: boolean }) => Promise<void>;
  loadOlderMessages: () => Promise<HistoryPageOutcome>;
  loadNewerMessages: () => Promise<HistoryPageOutcome>;
  cancelHistoryRequests: () => void;
  isLoadingHistory: boolean;
  isLoadingOlder: boolean;
  /** False until the first load for the current scope settles (loading curtain). */
  historyPrimed: boolean;
  /** Transient highlight ring on the deep-link anchor row (3s TTL). */
  highlightedMessageId: string | null;
  /** Non-null while landing on an anchor — full-cover loading overlay. */
  anchorLandingId: string | null;
  /** MessageList callback: anchor confirmed in viewport, drop the curtain. */
  handleAnchorReady: () => void;
}

export function useChatHistory({
  selectedBot,
  selectedUser,
  sessionId,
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
  setLastAnimation,
  scrollContainerRef,
  unlockAndFollow,
  followBottom,
  lockScroll,
  updateScrollGeometry,
  setScrollSuspended,
}: UseChatHistoryArgs): ChatHistoryApi {
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const requestScope = JSON.stringify([selectedBot, selectedUser, sessionId, anchorMessageId]);
  const owner = useMemo(() => new HistoryRequestOwner(requestScope), [requestScope]);
  useLayoutEffect(() => () => owner.invalidate(), [owner]);
  const { isLoadingOlder, loadOlderMessages, loadNewerMessages } = useHistoryPagination({
    selectedBot, selectedUser, sessionId, fetchToolActivity, owner,
  });
  const [historyPrimed, setHistoryPrimed] = useState(false);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  // Anchor-landing curtain: the ID we're currently landing on, or null when
  // not landing. While non-null we render a full-cover loading overlay so
  // the user never sees the in-between states (initial render with wrong
  // scroll, virtualizer remeasure cascade, scroll-to-index retries). Cleared
  // by `handleAnchorReady` once MessageList confirms the anchor is in
  // viewport, or by a safety timeout below if the row never settles.
  const [anchorLandingId, setAnchorLandingId] = useState<string | null>(null);
  const anchorLandingTimeoutRef = useRef<number | null>(null);
  const handleAnchorReady = useAnchorCurtainLifecycle({
    anchorMessageId, anchorLandingId, anchorLandingTimeoutRef, setAnchorLandingId, setScrollSuspended,
  });
  // Tracks the (bot, anchor) we've already loaded a window for, so a re-render
  // doesn't re-trigger the around fetch on every keystroke or scroll.
  const anchorLoadedKeyRef = useRef<string | null>(null);
  const lastLoadedScopeKeyRef = useRef<string | null>(null);
  const loadedScopeByBotRef = useRef<Record<string, string>>({});

  const loadRecentHistory = useCallback(async (showLoading = true, opts?: { authoritativeTail?: boolean; underLiveStream?: boolean }) => {
    // underLiveStream (TASK-2034): fill in a bot's never-loaded history while
    // this tab owns its live stream. Callers pass showLoading=false so the
    // additive merge keeps the streaming rows (first copy of an id wins), and
    // tool activity is fetched incrementally so live SSE tool cards survive.
    const underLiveStream = opts?.underLiveStream === true;
    // A long SSE gap needs a DB-authoritative tail, not the usual additive
    // background sync (which cannot remove stale local rows).
    const authoritativeTail = opts?.authoritativeTail === true;
    if (!selectedBot) return;
    const request = owner.begin("replace")!;

    if (showLoading) {
      setHistoryPrimed(false);
      useChatStore.getState().clearMessages(selectedBot);
      setPendingActivityByMessageId({});
      // Preserve resume refs if a resume is already active for this bot.
      // When the user resolves (selectedUser: "" → an id) the effect re-fires
      // for the SAME bot and would otherwise wipe resume state set moments
      // earlier, losing buffered turn_complete events and polling.
      const hasActiveResume = resumeController.getResumeTurnId() !== null || getPendingTurns(selectedBot).size > 0;
      if (!hasActiveResume) {
        resumeController.setResumeTurnId(null);
        bufferedTurnCompleteRef.current = [];
        clearPendingTurns(selectedBot);
        bumpPendingTurns();
        // Only kill the poll if it's for THIS bot — don't destroy another
        // bot's active poll when prefs sync switches selectedBot.
        resumeController.stopIfPollingForBot(selectedBot);
      }
      setIsLoadingHistory(true);
    }

    try {
      const requestedLimit = HISTORY_PAGE_SIZE;

      const params = new URLSearchParams({
        botId: selectedBot,
        limit: String(requestedLimit),
      });
      if (selectedUser) {
        params.set("user_id", selectedUser);
      }
      // TASK-254: selected-thread view scopes the load to that session.
      if (sessionId) {
        params.set("session_id", sessionId);
      }

      let usedUserFilter = Boolean(selectedUser);
      params.set("debug_scope", "1");
      const response = await fetch(`/api/chat/history?${params.toString()}`, { cache: "no-store" });
      if (!request.isCurrent()) return;
      if (!response.ok) {
        // Background reconnect checks must never erase an already-visible
        // transcript when the app is still coming back from a restart.
        if (showLoading) useChatStore.getState().clearMessages(selectedBot);
        return;
      }

      const historyPayload = await response.json();
      if (!request.isCurrent()) return;
      const normalizedHistory = normalizeHistoryPayload(historyPayload);
      const scope = parseHistoryScope(historyPayload);
      if (typeof scope?.usedUserFilter === "boolean") {
        usedUserFilter = scope.usedUserFilter;
      }

      let mappedMessages = normalizedHistory.messages;
      let nextHasMore = normalizedHistory.hasMore;
      let nextOldestTimestamp = normalizedHistory.oldestTimestamp;

      if (showLoading && mappedMessages.length > HISTORY_INITIAL_MAX_MESSAGES) {
        mappedMessages = mappedMessages.slice(-HISTORY_INITIAL_MAX_MESSAGES);
        nextHasMore = true;
        const localOldest = messageTimestampToEpochSeconds(mappedMessages[0]?.timestamp);
        if (localOldest !== null) {
          nextOldestTimestamp = localOldest;
        }
      }

      // Turn-log enrichment (token usage, cache completion time, changed files)
      // is safe in every scope because it joins only by an exact visible user
      // message ID. Selected threads disable synthetic turn-log rows, since turn
      // logs themselves are not session-scoped and must never import another
      // thread's conversation into this transcript (TASK-254).
      ({ mappedMessages, nextHasMore, nextOldestTimestamp, usedUserFilter } =
        await backfillFromTurnLogs({
          selectedBot,
          selectedUser,
          usedUserFilter,
          mappedMessages,
          nextHasMore,
          nextOldestTimestamp,
          synthesizeMissingMessages: !sessionId,
        }));
      if (!request.isCurrent()) return;

      // Fallback: derive oldestTimestamp from messages when backend doesn't provide it
      nextOldestTimestamp = oldestForPage(nextHasMore, nextOldestTimestamp, mappedMessages);

      const previous = useChatStore.getState().getBotState(selectedBot);
      const { messages: nextMessages, hasMore: resolvedHasMore, oldest: resolvedOldest } = resolveRecentHistory({
        existing: previous.messages, tail: mappedMessages, authoritativeTail, showLoading,
        scopeMatches: lastLoadedScopeKeyRef.current === `${selectedBot}::${selectedUser || "*"}::${sessionId ?? "-"}`,
        hasMore: nextHasMore, oldest: nextOldestTimestamp,
        previousHasMore: previous.hasMore, previousOldest: previous.oldestTimestamp,
        isPendingLocal: (message) => message.role === "user" && !!message.id
          && useOrdinaryQueuedDeliveries.getState().messages[message.id]?.botId === selectedBot,
      });
      nextHasMore = resolvedHasMore;
      nextOldestTimestamp = resolvedOldest;
      // TASK-3013: an unchanged background merge returns the same array; don't
      // re-sort it into a new reference and redraw the transcript.
      if (nextMessages !== previous.messages || !previous.historyLoaded) useChatStore.getState().setMessages(selectedBot, nextMessages);
      refreshHistoryAuthorPresentations(mappedMessages);
      useChatStore.getState().setPagination(selectedBot, nextHasMore, nextOldestTimestamp);
      // A fresh live-tail load means there are no more messages NEWER than
      // what we just loaded — the tail IS the tail. Explicitly clear any
      // forward-pagination state left over from a prior deep-link landing,
      // since neither `clearMessages` (background-sync path skips it) nor
      // `setPagination` (older-direction only) would otherwise touch it.
      // Without this, MessageList's `onScrollCombined` near-bottom hook
      // keeps firing `loadNewerMessages` and the appended pages destabilize
      // the virtualizer's totalSize during scroll-to-bottom.
      const tailNewest = messageTimestampToEpochSeconds(nextMessages[nextMessages.length - 1]?.timestamp);
      useChatStore.getState().setNewerPagination(selectedBot, false, tailNewest);
      useChatStore.getState().setHistoryUsesUserFilter(selectedBot, usedUserFilter);
      lastLoadedScopeKeyRef.current = `${selectedBot}::${selectedUser || "*"}::${sessionId ?? "-"}`;
      loadedScopeByBotRef.current[selectedBot] = lastLoadedScopeKeyRef.current;
      lastBackgroundSyncRef.current[selectedBot] = Date.now();

      // Resume check: fetch recent turn logs BEFORE tool activity fetch.
      // Setting refs early ensures SSE events arriving during the fetch are
      // keyed by message_id (not turn_id).  The full scan (pending-turn
      // re-registration, synthetic user messages, partial-response stash)
      // lives in history/resumeScan.ts.
      let isResuming = false;
      let resumeUserMsgId: string | null = null;
      let pendingTurnTriggerMsgIds: string[] = [];
      // Resume scan is turn-log driven (not session-scoped) — skip it in a
      // selected-thread view so it can't inject synthetic rows from other
      // threads into the scoped transcript (TASK-254).
      if ((showLoading || authoritativeTail) && !suppressResumeRef.current && !sessionId) {
        const scan = await runResumeScan({
          selectedBot,
          selectedUser,
          isAgent: isAgentBotRef.current,
          mappedMessages,
          getPendingTurns,
          bumpPendingTurns,
          resumeController,
          setIsStreaming,
          setIsLoading,
          setLastAnimation,
          unlockAndFollow,
          followOnResume: !authoritativeTail,
          isCurrent: request.isCurrent,
        });
        if (!request.isCurrent()) return;
        isResuming = scan.isResuming;
        resumeUserMsgId = scan.resumeUserMsgId;
        pendingTurnTriggerMsgIds = scan.pendingTurnTriggerMsgIds;
      }

      // Fetch tool activity — incremental when resuming so SSE events
      // that arrived before this point are preserved rather than wiped.
      // Pass pending-turn trigger_message_ids so an in-progress agent run
      // whose user message isn't in the recent-history window still gets
      // its already-persisted tool calls fetched on resume.
      await fetchToolActivity(mappedMessages, usedUserFilter, isResuming || underLiveStream, pendingTurnTriggerMsgIds, request.isCurrent);
      if (!request.isCurrent()) return;
      // Durable queued sends survive reloads/other tabs: rebuild their badge.
      if (isAgentBotRef.current) void hydrateOrdinaryQueuedDeliveries(selectedBot, selectedUser);

      // When resuming, re-key any SSE events that arrived before refs
      // were set (they'll be stored under turn_id instead of message_id).
      if (isResuming) {
        if (resumeUserMsgId) {
          const knownMessageIds = new Set(mappedMessages.map((m) => m.id));
          useChatStore.getState().reKeyOrphanedActivity(selectedBot, knownMessageIds, resumeUserMsgId);
        }
        chatTrace("[ChatUI] Resume: activating streaming for", resumeUserMsgId || "agent turns");

        // Drain any turn_complete events that arrived via SSE before we
        // set the resume refs.  Re-dispatch them so onTurnComplete can
        // match them now.
        const buffered = bufferedTurnCompleteRef.current.splice(0);
        if (buffered.length > 0) {
          chatTrace("[ChatUI] Replaying", buffered.length, "buffered turn_complete events");
          for (const evt of buffered) {
            window.dispatchEvent(new CustomEvent("app:turn-complete", { detail: evt }));
          }
        }

        // Safety-net polling: if the SSE turn_complete event was lost (ACK'd
        // server-side but never received by the browser), poll the turn log
        // periodically and finalize when the backend reports completion.
        // Same-bot calls restart the poll; cross-bot calls are NO-OPs.
        // See useResumeController.ts for the full FSM (interval cadence,
        // tracked turn-id set, synthesized turn_complete events).
        resumeController.start({
          bot: selectedBot,
          user: selectedUser,
        });
      }
    } catch (error) {
      if (!request.isCurrent()) return;
      console.error("Failed to fetch history:", error);
      if (showLoading) {
        useChatStore.getState().clearMessages(selectedBot);
      }
    } finally {
      request.finish();
      if (request.isCurrent()) setIsLoadingHistory(false);
      requestAnimationFrame(() => {
        if (!request.isCurrent()) return;
        // Force-scroll to the tail only on explicit loads (bot switch, abort
        // cleanup, manual refresh). Background syncs (showLoading=false) run
        // unprompted while the user may be scrolled up reading — those must
        // respect the scroll lock or the transcript yanks to the bottom.
        if (showLoading) {
          unlockAndFollow({ settle: true });
        } else {
          followBottom({ settle: true });
        }
        setHistoryPrimed(true);
      });
    }
  }, [owner, selectedBot, selectedUser, sessionId, fetchToolActivity, bumpPendingTurns, clearPendingTurns, getPendingTurns, unlockAndFollow, followBottom, resumeController, suppressResumeRef, isAgentBotRef, bufferedTurnCompleteRef, lastBackgroundSyncRef, setPendingActivityByMessageId, setIsStreaming, setIsLoading, setLastAnimation]);

  // Tracks, per bot, whether this bot had a LIVE http stream the last time the
  // scope effect observed it. Used to detect the stream-just-ended transition
  // at turn end so the background sync can skip the redundant, flash-causing
  // refetch (see the background-sync gate below).
  const hadLiveStreamRef = useRef<Record<string, boolean>>({});
  const takeDeferredGapRebase = useLongGapHistoryRebase({
    selectedBot, selectedUser, anchorMessageId, chatStreamRef, loadRecentHistory,
  });

  useEffect(() => {
    if (!selectedBot) return;

    // Abort guard: when the effect re-runs (bot/user change) or the component
    // unmounts (route transition), set `stale` so queued microtasks from
    // this invocation don't fire. This prevents the departing ChatUI instance
    // from double-fetching during a soft navigation between /chat/[bot] pages.
    let stale = false;
    const markStale = () => { stale = true; };

    // Leaving ANY anchored window is an explicit latest navigation, even if
    // forward paging reached its end or a live stream is currently active.
    if (!anchorMessageId && anchorLoadedKeyRef.current !== null) {
      anchorLoadedKeyRef.current = null;
      queueMicrotask(() => { if (!stale) void loadRecentHistory(true); });
      return markStale;
    }

    // A long-gap rebase deferred during a browser-owned HTTP stream runs as
    // soon as that stream finishes; never replace an in-flight local answer.
    if (!anyBotStreamActive && !anchorMessageId && takeDeferredGapRebase(selectedBot)) {
      queueMicrotask(() => { if (!stale) void loadRecentHistory(false, { authoritativeTail: true }); });
      return markStale;
    }

    // Deep-link landing — URL contains `?message=<id>`.
    //
    // Load a window around the anchor instead of the live tail. Tracked per
    // (bot, anchor) tuple so a re-render with the same anchor doesn't refetch.
    // When the user clears the anchor (programmatic navigation or anchor
    // change), the effect falls through to the normal mount path below.
    // `loadHistoryAroundMessage` is declared further down the file, so we
    // dispatch via the ref to avoid a use-before-decl ordering trap.
    if (anchorMessageId) {
      const anchorKey = JSON.stringify([selectedBot, selectedUser, sessionId, anchorMessageId]);
      if (anchorLoadedKeyRef.current !== anchorKey) {
        anchorLoadedKeyRef.current = anchorKey;
        // Show the loading curtain *before* the async work starts so the user
        // doesn't see one frame of stale chat between URL change and the
        // around fetch resolving.
        setAnchorLandingId(anchorMessageId);
        // Safety: if the virtualizer never reports the anchor in viewport
        // (broken row, terminal layout shift, network stall), drop the
        // curtain after 4 seconds so we never trap the user behind it.
        if (anchorLandingTimeoutRef.current !== null) {
          window.clearTimeout(anchorLandingTimeoutRef.current);
        }
        anchorLandingTimeoutRef.current = window.setTimeout(() => {
          anchorLandingTimeoutRef.current = null;
          setAnchorLandingId((cur) => (cur === anchorMessageId ? null : cur));
        }, 4000);
        queueMicrotask(() => {
          if (stale) return;
          void loadHistoryAroundMessageRef.current?.(anchorMessageId);
        });
      }
      return markStale;
    }
    // No anchor (or anchor was cleared) — make sure a future re-anchor reloads
    // even if its key was previously cached.
    anchorLoadedKeyRef.current = null;

    const requestedScopeKey = `${selectedBot}::${selectedUser || "*"}::${sessionId ?? "-"}`;
    const scopeChanged = lastLoadedScopeKeyRef.current !== requestedScopeKey;

    if (scopeChanged) {
      // Drop any turn_complete events buffered for the *previous* scope —
      // they belong to a long-since-departed bot and would otherwise sit
      // in the ref until the next resume drain (or forever).
      bufferedTurnCompleteRef.current = [];

      // Check if the target bot already has messages in the Zustand store.
      // Messages persist per-bot across switches — no need to clear and
      // refetch when we already have them. Show cached instantly, then do a
      // non-blocking background sync to pick up anything new.
      //
      // TASK-254: the bucket is per BOT, not per thread — cached content is
      // only trustworthy when neither the requested nor the previously-loaded
      // scope was thread-selected. Any session involvement forces a clean
      // reload so a scoped transcript never flashes continuous rows (or vice
      // versa).
      const prevKey = lastLoadedScopeKeyRef.current;
      const sessionInPlay = sessionId !== null || (!!prevKey && !prevKey.endsWith("::-"));
      const targetBotState = useChatStore.getState().getBotState(selectedBot);
      const hasCachedHistory = !sessionInPlay && targetBotState.historyLoaded && !targetBotState.hasMoreNewer;

      // Deterministic rebase whenever bot/user scope changes. Wrap the synchronous
      // setState calls in queueMicrotask so they happen in a callback (satisfies
      // react-hooks/set-state-in-effect).
      queueMicrotask(() => {
        if (stale) return; // Component unmounted or effect re-ran — abort.
        setIsStreaming(false);
        setIsLoading(false);

        if (anyBotStreamActive) {
          // Adopting the live store completes scope setup just like a fetch.
          // Otherwise stream completion looks like a NEW scope and force-unlocks.
          lastLoadedScopeKeyRef.current = requestedScopeKey;
          hadLiveStreamRef.current[selectedBot] = chatStreamRef.current
            .getStreamsForBot(selectedBot).some(s => s.status === "streaming");
          // The previous scope's load was invalidated with this scope change,
          // so its finally never clears the curtain; nothing else will here.
          setIsLoadingHistory(false);
          setHistoryPrimed(true);
          // Still scroll to bottom, so the user lands at the tail when
          // switching to this bot. rAF so the virtualizer has rendered first.
          requestAnimationFrame(() => { if (!stale) unlockAndFollow({ settle: true }); });
          // The store holds this bot's transcript only if its history was
          // loaded earlier this session. A stream started from elsewhere, or a
          // reload cleared/abandoned mid-turn, leaves just the live rows
          // (TASK-2034): fill in the history without displacing them.
          // (An anchored window stays as is: an additive tail would leave a gap.)
          if (!targetBotState.historyLoaded) {
            void loadRecentHistory(false, { underLiveStream: true });
          }
          return;
        }

        if (hasCachedHistory) {
          // Show cached messages immediately — no blank screen.
          const hasPending = getPendingTurns(selectedBot).size > 0;
          setIsLoadingHistory(false);
          setIsStreaming(hasPending);
          setIsLoading(hasPending);
          requestAnimationFrame(() => {
            if (stale) return;
            unlockAndFollow({ settle: true });
            setHistoryPrimed(true);
          });
          // A bot switch must honor the same freshness/active-turn gate as a
          // same-scope render. Otherwise A→B→A starts a full history/backfill
          // chain every time, rebuilding already-current streaming tool rows.
          lastLoadedScopeKeyRef.current = requestedScopeKey;
          const scopeKnown = loadedScopeByBotRef.current[selectedBot] === requestedScopeKey;
          const lastSync = lastBackgroundSyncRef.current[selectedBot] ?? 0;
          const agentStreaming = isAgentBotRef.current && hasPending;
          if (!scopeKnown || (!agentStreaming && Date.now() - lastSync > BACKGROUND_SYNC_COOLDOWN_MS)) {
            void loadRecentHistory(false);
          }
          return;
        }

        void loadRecentHistory(true);
      });
      return markStale;
    }

    // Messages live in the Zustand store per-bot — no save/restore needed.
    // If this bot's history is already loaded for the same scope, show it instantly.
    //
    // EXCEPTION: a cached anchored window (loaded via `?message=`) ends short
    // of the live tail (hasMoreNewer=true). Revisiting the bot WITHOUT an
    // anchor in the URL should show the live tail, not the stale window —
    // otherwise the user clicks back into a bot they last deep-linked to and
    // sees an arbitrary historical slice with no scroll-to-bottom.
    const bs = useChatStore.getState().getBotState(selectedBot);
    const cachedIsAnchoredWindow = bs.hasMoreNewer;
    if (bs.historyLoaded && !cachedIsAnchoredWindow) {
      const hasPending = getPendingTurns(selectedBot).size > 0;
      queueMicrotask(() => {
        setIsLoadingHistory(false);
        setIsStreaming(hasPending);
        setIsLoading(hasPending);
      });
      requestAnimationFrame(() => {
        // This branch only runs for SAME-scope effect re-runs (a scope change
        // takes the scopeChanged branch above and reloads). Those re-runs are
        // mostly `anyBotStreamActive` flips — ANY bot's stream starting or
        // ending — which can land while the user is scrolled up reading.
        // followBottom respects the scroll lock; unlockAndFollow here was a
        // force-scroll that yanked locked readers to the bottom on every
        // stream transition.
        followBottom({ settle: true });
        setHistoryPrimed(true);
      });
      // Background sync only if stale (>30s since last sync for this bot).
      // Skip for agent bots while streaming — their data comes from SSE,
      // and a DB fetch mid-stream causes visible tool-list rebuilds.
      //
      // "Streaming" must include LIVE HTTP streams, not just the pending-
      // turn set: pendingTurns is only populated after a stream ends (or
      // by the resume scan), so during the live request `hasPending` is
      // false and this effect — which re-runs the moment a stream starts
      // because `anyBotStreamActive` flips — used to fire the sync a
      // second into every agent turn. That mid-turn sync raced the
      // server's user-row persist and synthesized a duplicate user
      // message that knocked out the streaming bubble (see the turn-log
      // backfill in loadRecentHistory).
      const lastSync = lastBackgroundSyncRef.current[selectedBot] ?? 0;
      const hasLiveStream = chatStreamRef.current
        .getStreamsForBot(selectedBot)
        .some((s) => s.status === "streaming");
      const agentStreaming = isAgentBotRef.current && (hasPending || hasLiveStream);

      // Detect "a live stream for this bot just ended". This effect re-runs the
      // instant `anyBotStreamActive` flips false at turn end — at which point
      // the SSE turn_complete has ALREADY delivered the authoritative final
      // messages + tool activity for the turn. A background DB refetch here is
      // pure redundancy, and it is actively harmful: loadRecentHistory does a
      // wholesale setMessages replace + a NON-incremental fetchToolActivity,
      // which momentarily drops the turn's tool cards and re-adds them. That
      // collapse/re-expand of the assistant turn IS the "flash / tool calls
      // shifting in and out" at turn end (confirmed via perf trace: a 0.85
      // layout-shift right after loadRecentHistory fires).
      //
      // So treat the just-ended stream as the sync it effectively is: stamp the
      // cooldown and skip the refetch. A genuine drift is still caught by the
      // next sync 30s later. (Tracking is keyed off THIS bot's live stream, so
      // another bot's stream flipping can't trip it.)
      const hadLiveStream = hadLiveStreamRef.current[selectedBot] ?? false;
      hadLiveStreamRef.current[selectedBot] = hasLiveStream;
      const streamJustEnded = hadLiveStream && !hasLiveStream;
      if (streamJustEnded) {
        lastBackgroundSyncRef.current[selectedBot] = Date.now();
      }

      if (!agentStreaming && !streamJustEnded && Date.now() - lastSync > BACKGROUND_SYNC_COOLDOWN_MS) {
        lastBackgroundSyncRef.current[selectedBot] = Date.now();
        void loadRecentHistory(false);
      }
      return markStale;
    }

    // queueMicrotask wraps the state writes in a callback to satisfy
    // react-hooks/set-state-in-effect.
    queueMicrotask(() => {
      if (stale) return; // Component unmounted or effect re-ran — abort.
      setIsStreaming(false);
      setIsLoading(false);

      if (anyBotStreamActive) {
        setHistoryPrimed(true);
        requestAnimationFrame(() => { if (!stale) followBottom({ settle: true }); });
        // Unloaded history (not an anchored window): fill it in under the
        // live stream rather than waiting for the turn to end.
        if (!bs.historyLoaded) void loadRecentHistory(false, { underLiveStream: true });
        return;
      }
      // A stream-adopted scope may not have fetched history yet. Completing
      // that fetch is background reconciliation, not a fresh navigation.
      void loadRecentHistory(cachedIsAnchoredWindow);
    });
    return markStale;
  }, [anyBotStreamActive, getPendingTurns, loadRecentHistory, selectedBot, selectedUser, sessionId, anchorMessageId, followBottom, unlockAndFollow, chatStreamRef, isAgentBotRef, bufferedTurnCompleteRef, lastBackgroundSyncRef, setIsStreaming, setIsLoading, takeDeferredGapRebase]);

  // Deep-link landing — load a window around the anchor message ID.
  //
  // Replaces the chat store's messages with the returned window so the user
  // sees the matched message centred. Sets BOTH pagination directions from
  // the response's has_older / has_newer flags + oldest/newest timestamps:
  // the user can paginate up via the existing loadOlderMessages and down via
  // the new loadNewerMessages. Triggers a transient highlight ring on the
  // anchor row via highlightedMessageId state.
  const loadHistoryAroundMessage = useCallback(async (messageId: string) => {
    if (!selectedBot || !messageId) return;
    const request = owner.begin("replace")!;
    setIsLoadingHistory(true);
    try {
      const response = await fetch(
        `/api/chat/history/around?botId=${encodeURIComponent(selectedBot)}&messageId=${encodeURIComponent(messageId)}&before=30&after=10${selectedUser ? `&user_id=${encodeURIComponent(selectedUser)}` : ""}${sessionId ? `&session_id=${encodeURIComponent(sessionId)}` : ""}`,
        { cache: "no-store" },
      );
      if (!request.isCurrent()) return;
      if (!response.ok) {
        // Anchor not found / backend unavailable — fall back to the normal
        // newest-first load so the user lands on something rather than an
        // empty screen.
        console.warn(`[deep-link] around fetch failed (${response.status}); falling back to recent history`);
        await loadRecentHistoryRef.current?.(true);
        return;
      }
      const payload = await response.json();
      if (!request.isCurrent()) return;
      const normalized = normalizeHistoryPayload(payload);
      if (normalized.messages.length === 0) {
        await loadRecentHistoryRef.current?.(true);
        return;
      }
      // Deep-link landings explicitly do NOT want to land at the live tail —
      // they want to land on the anchor. Drop sticky/forced auto-scroll
      // before pushing messages into the store so the downstream effects
      // that key on `messages` don't immediately snap to bottom and race
      // MessageList's scroll-to-anchor.
      lockScroll();
      // Cross-bot deep-link: the chat scroll container is the SAME DOM
      // element across bot switches (ChatUI never unmounts between
      // /chat/<old>?message=… and /chat/<new>?message=…). Its scrollTop
      // therefore carries over from the prior bot — often near the
      // bottom — and the new bot's messages get virtualized off of that
      // stale position. Reset to top so the subsequent
      // virtualizer.scrollToIndex(anchor) lands without fighting leftover
      // scroll math.
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
        updateScrollGeometry("locked");
      }
      useChatStore.getState().setMessages(selectedBot, normalized.messages);
      useChatStore.getState().setPagination(selectedBot, !!payload.has_older, normalized.oldestTimestamp);
      useChatStore.getState().setNewerPagination(
        selectedBot,
        !!payload.has_newer,
        typeof payload.newest_timestamp === "number"
          ? payload.newest_timestamp
          : messageTimestampToEpochSeconds(normalized.messages[normalized.messages.length - 1]?.timestamp),
      );
      useChatStore.getState().setHistoryLoaded(selectedBot, true);
      // An owned jump must keep that owner on both subsequent page directions.
      const jumpUsesUserFilter = Boolean(selectedUser);
      useChatStore.getState().setHistoryUsesUserFilter(selectedBot, jumpUsesUserFilter);
      void fetchToolActivity(normalized.messages, jumpUsesUserFilter, true);
      // Mark the anchor for the highlight ring; cleared after a 3s TTL so
      // the user has time to perceive "I arrived here" without the ring
      // hanging around indefinitely. The transition-shadow on the row
      // softens the fade-out.
      setHighlightedMessageId(messageId);
      window.setTimeout(() => {
        setHighlightedMessageId((cur) => (cur === messageId ? null : cur));
      }, 3000);
    } catch (error) {
      if (!request.isCurrent()) return;
      console.error("Failed to load history around message:", error);
      await loadRecentHistoryRef.current?.(true);
    } finally {
      request.finish();
      if (request.isCurrent()) {
        setIsLoadingHistory(false);
        setHistoryPrimed(true);
      }
    }
  }, [owner, selectedBot, selectedUser, sessionId, fetchToolActivity, lockScroll, updateScrollGeometry, scrollContainerRef]);

  // Forward-declare refs so the mount effect (above) and the around helper
  // (above) can reference loadRecentHistory + loadHistoryAroundMessage
  // without a use-before-decl ordering trap. Populated by the effects below.
  // react-hooks/immutability: pre-existing ChatUI idiom, moved verbatim
  // (TASK-193 phase 5).  These are deliberate latest-value ref syncs — the
  // rule flags writing a ref that earlier hooks closed over, but the earlier
  // reads happen exclusively inside callbacks/effects that execute after
  // this sync effect has populated the ref, so no stale read can occur.
  /* eslint-disable react-hooks/immutability */
  const loadRecentHistoryRef = useRef<((showLoading?: boolean) => Promise<void>) | null>(null);
  useEffect(() => {
    loadRecentHistoryRef.current = loadRecentHistory;
  }, [loadRecentHistory]);
  const loadHistoryAroundMessageRef = useRef<((messageId: string) => Promise<void>) | null>(null);
  useEffect(() => {
    loadHistoryAroundMessageRef.current = loadHistoryAroundMessage;
  }, [loadHistoryAroundMessage]);
  /* eslint-enable react-hooks/immutability */

  useRestartHistoryRecovery({ botId: selectedBot, historyPrimed, chatStreamRef, loadRecentHistory });

  // Diagnostic only (TASK-2300): if the priming spinner is still up 10 s after
  // the history request settled, log the state that decides it. No self-heal.
  useEffect(() => {
    if (!selectedBot || historyPrimed || isLoadingHistory) return;
    const timer = window.setTimeout(() => {
      console.error("[ChatHistory] priming spinner stuck 10s after history settled", JSON.stringify({
        bot: selectedBot,
        historyPrimed,
        owner: owner.describe(),
        isLoadingHistory,
        anyBotStreamActive,
        liveStream: chatStreamRef.current != null,
        messageCount: useChatStore.getState().getBotState(selectedBot).messages.length,
      }));
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [selectedBot, historyPrimed, isLoadingHistory, owner, anyBotStreamActive, chatStreamRef]);

  return {
    loadRecentHistory,
    loadOlderMessages,
    loadNewerMessages,
    cancelHistoryRequests: owner.invalidate,
    isLoadingHistory,
    isLoadingOlder,
    historyPrimed,
    highlightedMessageId,
    anchorLandingId,
    handleAnchorReady,
  };
}
