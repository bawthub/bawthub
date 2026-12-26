/**
 * SSE turn_complete handling — listens for `app:turn-complete` events
 * dispatched by the app-level unified SSE connection for turns this chat was
 * showing.  Owns the finalization sequence: streaming-flag clears, history
 * refresh for resumed turns, the persistence-race partial-text fallback commit,
 * and the pending tool-activity flush.  The live-turn record itself is retired
 * by handleTurnComplete before the event is dispatched.
 *
 * The handler logic lives in a useEffectEvent so the listener effect itself
 * has an empty dep array while still reading fresh values for selectedUser /
 * fetchToolActivity.
 *
 * The pendingActivityByMessageId ref mirror lives here with its only consumers:
 * the handler reads `.current` AFTER awaiting the history fetch, so the
 * mirror cannot be replaced by useEffectEvent's render-fresh closure (which
 * snapshots at event-dispatch time, not post-await).
 */
import { useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { useChatStore, type Message } from "../useChatStore";
import { normalizeHistoryPayload, parseHistoryScope } from "../history/normalize";
import { oldestForPage, resolveRecentHistory } from "../history/rebaseRecentTail";
import type { TurnCompleteEvent } from "../useUnifiedEventStream";
import type { SessionResetDetail } from "../unifiedSessionResetHandler";
import type { ChatStreamContextValue } from "../stream/ChatStreamContext";
import type { ToolActivityCall } from "../activity/agentActivity";
import { eventTargetsDisplayedThread, getCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import { streamMatchesTerminal } from "../stream/terminalStreamCleanup";
import { liveTurns } from "./liveTurns";
import { matchesProjectedTurn } from "./matchesProjectedTurn";
import { adoptSavedReply, buildFailedTurnMessage, buildTurnFallbackMessage, isFailedTurn, isStoppedTurn, type TurnFallbackInput } from "./settleTurn";
import { chatTrace } from "../chatDebug";
import { awaitStreamDelivered, turnEndNeedsHistory } from "../stream/deliveredStreams";
import { turnWasShed } from "../stream/unifiedEventAdmission";
import { onAppEvent } from "@/lib/appEvents";

export interface UseTurnCompleteArgs {
  selectedUser: string;
  /** Local pending-activity state (ChatUI-owned) — mirrored into a ref here. */
  pendingActivityByMessageId: Record<string, ToolActivityCall[]>;
  // Ref mirrors owned by ChatUI (shared with the history loaders).
  selectedBotRef: RefObject<string>;
  isAgentBotRef: RefObject<boolean>;
  lastBackgroundSyncRef: RefObject<Record<string, number>>;
  chatStreamRef: RefObject<ChatStreamContextValue>;
  fetchToolActivity: (
    historyMessages: Message[],
    includeUserFilter?: boolean,
    incremental?: boolean,
    extraMessageIds?: string[],
  ) => Promise<void>;
  // ChatUI-owned state setters.
  setIsLoading: (value: boolean) => void;
  setPendingActivityByMessageId: (value: Record<string, ToolActivityCall[]>) => void;
  followBottom: (options?: { force?: boolean; settle?: boolean }) => void;
}

export function useTurnComplete({
  selectedUser,
  pendingActivityByMessageId,
  selectedBotRef,
  isAgentBotRef,
  lastBackgroundSyncRef,
  chatStreamRef,
  fetchToolActivity,
  setIsLoading,
  setPendingActivityByMessageId,
  followBottom,
}: UseTurnCompleteArgs): void {
  const pendingActivityByMessageIdRef = useRef(pendingActivityByMessageId);
  useEffect(() => { pendingActivityByMessageIdRef.current = pendingActivityByMessageId; }, [pendingActivityByMessageId]);

  // Listen for turn_complete events dispatched by the app-level SSE connection.
  // Handles both single-turn resume (non-agent) and multi-turn agent flows.
  // The actual handler logic lives in a useEffectEvent so the effect itself
  // only depends on `selectedUser` (the only value the rule was warning about)
  // while still reading fresh callbacks for fetchToolActivity / reconcile.
  const handleTurnCompleteSse = useEffectEvent(async (event: TurnCompleteEvent) => {
      chatTrace("[ChatUI] Turn complete via SSE:", event.turn_id, event.status, "bot:", event.bot_id,
        "selectedBot:", selectedBotRef.current, "shownRunning:", event.was_shown_running,
        "isAgent:", isAgentBotRef.current);

      if (event.bot_id !== selectedBotRef.current || !eventTargetsDisplayedThread(event.bot_id, event.session_id)) {
        // Keep turnToMessageId cached: late tool events that lack
        // trigger_message_id need this mapping to resolve to the correct user message.
        // Store/HTTP cleanup is authoritative and turn-scoped at app level;
        // this pane must not clear another thread's active stream markers.
        chatTrace("[ChatUI] Turn complete handled for background bot:", event.bot_id, "visible bot:", selectedBotRef.current);
        // TASK-3178: a background turn that lost events to the admission
        // breaker can't be repaired from its stream. Mark that bot's cached
        // history stale so the next visit reloads it once.
        if (turnWasShed(event.bot_id, event.turn_id)) useChatStore.getState().setHistoryLoaded(event.bot_id, false);
        return;
      }

      const ownsHttpStream = chatStreamRef.current.getStreamsForBot(event.bot_id)
        .some((stream) => streamMatchesTerminal(stream, event));
      // ChatStreamProvider's completion listener runs before this pane's and
      // can already have removed the matching transport. Its turn→message
      // mapping and active projection still identify this completed turn.
      const ownsProjection = matchesProjectedTurn(
        event.turn_id, useChatStore.getState().getBotState(event.bot_id),
      );
      if (!event.was_shown_running && !ownsHttpStream && !ownsProjection) {
        // Not a turn this chat showed. A resume scan still in flight sees it in
        // the completion ledger and leaves it alone.
        return;
      }

      // Keep turnToMessageId cached for the rest of the session: bridge.py
      // emits tool events without trigger_message_id, so late events for
      // this turn still need the cached mapping to land in the right bucket.
      // The mapping is bounded by total turns in the session and gets reset
      // in clearMessages on bot switch / history clear.

      const otherLiveTurns = liveTurns(event.bot_id).filter((turn) => turn.turnId !== event.turn_id).length;
      const hasMorePending = otherLiveTurns > 0 ||
        chatStreamRef.current.getStreamsForBot(event.bot_id).some(
          (stream) => stream.status === "streaming" && !streamMatchesTerminal(stream, event),
        );
      if (!hasMorePending) {
        setIsLoading(false);
      }

      // TASK-2767: a reply this tab received whole over its own stream is
      // already committed, so turn end must not reload history (replacing the
      // message list made the composer context bar blink). Only a resume,
      // another tab's turn, a dropped stream or a failed turn reloads. Delivery
      // is proven per assistant reply, never by an open stream or a prefix.
      const turnBot = selectedBotRef.current;
      const turnPairedUserMsgId = useChatStore.getState().getBotState(turnBot).turnToMessageId[event.turn_id];
      // A plain bot's turn_complete can beat its own HTTP [DONE]: start the
      // bounded wait now, await it only after the synchronous captures below.
      const deliveryCheck = awaitStreamDelivered(turnBot, event.assistant_message_id);
      // Pin the pane this turn ended in. Anything after an await re-checks it
      // before touching pane-local state (history, pagination, pending activity).
      const turnThread = getCurrentDisplayedThread(turnBot);
      const stillOnTurnPane = () =>
        selectedBotRef.current === turnBot && getCurrentDisplayedThread(turnBot) === turnThread;

      // Clear any partial-response cache for this turn's paired user message.
      // <InFlightBubble> reads partialResponseByUserMsgId for the resume-time
      // progress UX; once the turn completes there's a real assistant message
      // (or one's about to land via history fetch below), so the cache is no
      // longer needed and could otherwise confuse a future bubble.
      //
      // CAPTURE the text before clearing: turn_complete can beat the server's
      // history write, so the fetch below may come back WITHOUT the assistant
      // row.  In that race this cache held the only copy of the aggregated
      // response — wiping it unconditionally made the bubble vanish until the
      // next refresh.  The captured text backs the fallback commit below.
      const turnState = useChatStore.getState().getBotState(turnBot);
      const turnPartialText = turnPairedUserMsgId
        ? (turnState.partialResponseByUserMsgId[turnPairedUserMsgId] || "").trim()
        : "";
      // Capture reasoning before clearPartialResponse removes text + reasoning in
      // lockstep. History finalization can lag turn_complete, so this may be the
      // only in-memory copy available during the resumed-bubble handoff.
      const turnPartialReasoning = turnPairedUserMsgId
        ? (turnState.partialReasoningByUserMsgId[turnPairedUserMsgId] || "").trim()
        : "";
      // App-level cleanup retires this cache after synchronous listeners have
      // captured it, and only if no concurrent turn shares the projection.

      // TASK-286: a Stop (abort) on a LIVE agent turn skips the history-fetch +
      // fallback-commit block below (gated to non-agent / resumed turns), so the
      // in-progress reply would vanish. The backend now persists the aborted
      // partial to {bot}_messages, and handleAbortTurn reloads history — but to
      // beat that race (and cover the abort-all path) commit the captured
      // partial locally now, for any bot type. The next history merge replaces
      // it with the server row, which has the same id.
      const turnAborted = isStoppedTurn(event);

      // TASK-790: a turn that died upstream (bridge watchdog timeout, CLI
      // crash, provider dead-air) must NEVER end silently. The backend now
      // persists partial + a visible "⚠️ Turn failed" marker as the assistant
      // row and carries the same text on the wire (response_text) plus the raw
      // reason (error_text). Commit it locally here: the live-agent branch
      // below never refetches history, so without this the bubble just stops
      // mid-sentence with no error and no retry hint — the exact silent death
      // this fixes. The server row merges over this by id later.
      const turnFailed = isFailedTurn(event);
      // TASK-1267: every local commit for this turn resolves to ONE row (server
      // UUID → existing copy → the turn's provisional id).
      const fallbackInput = (): TurnFallbackInput => ({
        messages: useChatStore.getState().getBotState(turnBot).messages,
        turnId: event.turn_id,
        serverId: event.assistant_message_id,
        replyToMessageId: turnPairedUserMsgId,
        partialText: turnPartialText,
        partialReasoning: turnPartialReasoning,
        stopped: turnAborted,
        now: () => new Date().toISOString(),
      });
      if (turnFailed) {
        useChatStore.getState().upsertMessage(turnBot, buildFailedTurnMessage(
          fallbackInput(), { responseText: event.response_text, errorText: event.error_text },
        ));
      }
      const abortedCommit = turnAborted ? buildTurnFallbackMessage(fallbackInput()) : null;
      if (abortedCommit) useChatStore.getState().upsertMessage(turnBot, abortedCommit);

      const streamDelivered = await deliveryCheck;
      // The operator left this pane during the wait. The message store is per
      // bot, not per thread, so any write now would land in the new pane; the
      // old thread reads its history when it is reopened.
      if (!stillOnTurnPane()) return;
      const isResumedTurn = isAgentBotRef.current && !streamDelivered;
      const fetchHistory = turnEndNeedsHistory({ delivered: streamDelivered, failed: turnFailed });
      chatTrace("[ChatUI] Turn complete: matched!", { shownRunning: event.was_shown_running, isResumedTurn, streamDelivered, isAgent: isAgentBotRef.current, willFetchHistory: fetchHistory });
      if (fetchHistory) {
        chatTrace("[ChatUI] Turn complete: fetching history for response...");
        try {
          const bot = turnBot;
          const user = selectedUser;
          const histParams = new URLSearchParams({ botId: bot, limit: String(Math.max(5, otherLiveTurns * 2 + 3)) });
          if (user) histParams.set("user_id", user);
          if (event.session_id) histParams.set("session_id", event.session_id);
          histParams.set("debug_scope", "1");
          const histRes = await fetch(`/api/chat/history?${histParams.toString()}`, { cache: "no-store" });
          if (histRes.ok) {
            const histPayload = await histRes.json();
            if (!stillOnTurnPane() || !eventTargetsDisplayedThread(bot, event.session_id)) return;
            const hist = normalizeHistoryPayload(histPayload);
            const scope = parseHistoryScope(histPayload);
            const previous = useChatStore.getState().getBotState(bot);
            // Recovered completions carry no reply text, so a failure commits a
            // generic note first. The saved reply says what really happened.
            const local = turnFailed && !event.response_text
              ? adoptSavedReply(previous.messages, hist.messages, event.assistant_message_id)
              : previous.messages;
            // This page is only the last few rows: pages the reader already
            // scrolled up to keep their place.
            const { messages: merged, hasMore, oldest } = resolveRecentHistory({
              existing: local, tail: hist.messages, authoritativeTail: false, showLoading: false, scopeMatches: true,
              hasMore: hist.hasMore, oldest: oldestForPage(hist.hasMore, hist.oldestTimestamp, hist.messages),
              previousHasMore: previous.hasMore, previousOldest: previous.oldestTimestamp,
            });
            useChatStore.getState().setMessages(bot, merged);
            useChatStore.getState().setPagination(bot, hasMore, oldest);
            useChatStore.getState().setHistoryUsesUserFilter(
              bot,
              typeof scope?.usedUserFilter === "boolean" ? scope.usedUserFilter : Boolean(user),
            );
            const useFilter = useChatStore.getState().getBotState(bot).historyUsesUserFilter;
            await fetchToolActivity(merged, useFilter, true);
            lastBackgroundSyncRef.current[bot] = Date.now();
          }
        } catch (error) {
          console.warn("[chat] turn completion history refresh failed", { botId: turnBot, turnId: event.turn_id, error });
        }

        // Persistence-race fallback: if the fetch above did NOT surface an
        // assistant reply for this turn (history write not committed yet, or
        // the fetch failed), re-commit the captured partial text so
        // the response stays visible.  The next history merge replaces it with
        // the persisted server row, which has the same id.
        // Even when history returned the assistant text, its reasoning column
        // may still be racing finalization. Graft the captured lane onto that
        // same row; otherwise create the usual local fallback. A later history
        // merge keeps the reasoning via deduplicateMessages.
        // The fetch (or its failure) can span a pane switch; the per-bot store
        // would show this fallback and these activity changes in the new pane.
        if (!stillOnTurnPane()) return;
        const raceCommit = buildTurnFallbackMessage(fallbackInput(), { onlyIfMissing: true });
        if (raceCommit) {
          chatTrace("[ChatUI] Turn complete: preserving partial answer/reasoning fallback for turn", event.turn_id);
          useChatStore.getState().upsertMessage(turnBot, raceCommit);
        }

        // Clear pending activity after DB data is loaded
        if (!hasMorePending) {
          setPendingActivityByMessageId({});
        }
        // For resumed agent bots, also flush any SSE-delivered activity
        if (isResumedTurn && !hasMorePending) {
          const pending = pendingActivityByMessageIdRef.current;
          if (Object.keys(pending).length > 0) {
            useChatStore.getState().mergeActivity(turnBot, pending);
          }
        }
      } else {
        // A delivered stream already carried this turn's tool activity: tool_end
        // events hold results, and turn_complete carries changed files with
        // their commit state. Flush it; no durable re-read (TASK-2767). A gap
        // in the event stream is reconciled by the app:resync catch-up.
        // The pane was re-checked right after the delivery wait.
        const pending = pendingActivityByMessageIdRef.current;
        if (Object.keys(pending).length > 0) {
          useChatStore.getState().mergeActivity(turnBot, pending);
        }
        if (!hasMorePending) setPendingActivityByMessageId({});
      }

      requestAnimationFrame(() => {
        followBottom({ settle: true });
      });
    });
  const handleSessionResetSse = useEffectEvent((event: SessionResetDetail) => {
    // TASK-3955: the turn that answers in the new session is still running, so
    // its typing row, loading state and resume stay.
    if (event.endedTurnIds) return;
    if (event.bot_id !== selectedBotRef.current) return;
    setIsLoading(false);
    setPendingActivityByMessageId({});
  });

  useEffect(() => {
    const offTurnComplete = onAppEvent("app:turn-complete", (event) => { void handleTurnCompleteSse(event); });
    const offSessionReset = onAppEvent("app:session-reset", (event) => { handleSessionResetSse(event); });
    return () => {
      offTurnComplete();
      offSessionReset();
    };
  }, []);
}
