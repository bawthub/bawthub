/**
 * SSE turn_complete handling — listens for `app:turn-complete` events
 * dispatched by the app-level unified SSE connection and resolves them
 * against the single-turn resume marker (non-agent bots) and the multi-turn
 * pending-turns map (agent bots).  Owns the finalization sequence: pending
 * cleanup, streaming-flag clears, history refresh for resumed/non-agent
 * turns, the persistence-race partial-text fallback commit, and the pending
 * tool-activity flush.
 *
 * The handler logic lives in a useEffectEvent so the listener effect itself
 * has an empty dep array while still reading fresh values for selectedUser /
 * fetchToolActivity.  Unmatched events
 * that arrive while a turn is streaming/loading are buffered on
 * `bufferedTurnCompleteRef`; useChatHistory's loadRecentHistory re-dispatches
 * them as window events after the resume refs are set, so they re-enter this
 * handler with full context.
 *
 * Extracted verbatim from ChatUI.tsx (TASK-193 phase 6).  The
 * pendingActivityByMessageId ref mirror moved here with its only consumers —
 * the handler reads `.current` AFTER awaiting the history fetch, so the
 * mirror cannot be replaced by useEffectEvent's render-fresh closure (which
 * snapshots at event-dispatch time, not post-await).
 */
import { useEffect, useEffectEvent, useRef, type RefObject } from "react";
import { useChatStore, deduplicateMessages, type Message } from "../useChatStore";
import { makeMessageId } from "../makeMessageId";
import { normalizeHistoryPayload, parseHistoryScope } from "../history/normalize";
import type { SessionResetEvent, TurnCompleteEvent } from "../useUnifiedEventStream";
import type { ChatStreamContextValue } from "../stream/ChatStreamContext";
import type { ResumeController } from "../stream/useResumeController";
import type { ToolActivityCall } from "../activity/agentActivity";
import { eventTargetsDisplayedThread, getCurrentDisplayedThread } from "../threads/currentDisplayedThread";
import { streamMatchesTerminal } from "../stream/terminalStreamCleanup";
import { matchesProjectedTurn } from "./matchesProjectedTurn";
import { adoptSavedReply, buildTurnFallbackMessage, type TurnFallbackInput } from "./turnFallbackCommit";
import { chatTrace } from "../chatDebug";
import { awaitStreamDelivered, turnEndNeedsHistory } from "../stream/deliveredStreams";
import { turnWasShed } from "../stream/unifiedEventAdmission";

export interface UseTurnCompleteArgs {
  selectedUser: string;
  /** Local pending-activity state (ChatUI-owned) — mirrored into a ref here. */
  pendingActivityByMessageId: Record<string, ToolActivityCall[]>;
  // Ref mirrors owned by ChatUI (shared with the history loaders).
  selectedBotRef: RefObject<string>;
  isAgentBotRef: RefObject<boolean>;
  isStreamingRef: RefObject<boolean>;
  isLoadingRef: RefObject<boolean>;
  bufferedTurnCompleteRef: RefObject<TurnCompleteEvent[]>;
  lastBackgroundSyncRef: RefObject<Record<string, number>>;
  chatStreamRef: RefObject<ChatStreamContextValue>;
  resumeController: ResumeController;
  // Pending-turn tracking (turns/usePendingAgentTurns).
  getPendingTurns: (botId: string) => Map<string, string>;
  deletePendingTurn: (botId: string, turnId: string) => void;
  clearPendingTurns: (botId: string) => void;
  bumpPendingTurns: () => void;
  fetchToolActivity: (
    historyMessages: Message[],
    includeUserFilter?: boolean,
    incremental?: boolean,
    extraMessageIds?: string[],
  ) => Promise<void>;
  // ChatUI-owned state setters.
  setIsStreaming: (value: boolean) => void;
  setIsLoading: (value: boolean) => void;
  setPendingActivityByMessageId: (value: Record<string, ToolActivityCall[]>) => void;
  followBottom: (options?: { force?: boolean; settle?: boolean }) => void;
}

export function useTurnComplete({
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
}: UseTurnCompleteArgs): void {
  const pendingActivityByMessageIdRef = useRef(pendingActivityByMessageId);
  useEffect(() => { pendingActivityByMessageIdRef.current = pendingActivityByMessageId; }, [pendingActivityByMessageId]);

  // Listen for turn_complete events dispatched by the app-level SSE connection.
  // Handles both single-turn resume (non-agent) and multi-turn agent flows.
  // The actual handler logic lives in a useEffectEvent so the effect itself
  // only depends on `selectedUser` (the only value the rule was warning about)
  // while still reading fresh callbacks for fetchToolActivity / reconcile.
  const handleTurnCompleteSse = useEffectEvent(async (e: Event) => {
      const event = (e as CustomEvent).detail as TurnCompleteEvent;
      chatTrace("[ChatUI] Turn complete via SSE:", event.turn_id, event.status, "bot:", event.bot_id,
        "selectedBot:", selectedBotRef.current, "resumeRef:", resumeController.getResumeTurnId(),
        "pendingTurns:", Array.from(getPendingTurns(event.bot_id).keys()),
        "isAgent:", isAgentBotRef.current, "isStreaming:", isStreamingRef.current);

      // Match against single-turn resume OR multi-turn agent pending set.
      // Keep this before the selected-bot guard: the app-level SSE stream
      // intentionally receives events for every subscribed bot, and a
      // completion for a background bot must still clean up global per-bot
      // state instead of being discarded just because another bot is visible.
      const botPending = getPendingTurns(event.bot_id);
      const isSingleResume = resumeController.getResumeTurnId() !== null && event.turn_id === resumeController.getResumeTurnId();
      const isAgentPending = botPending.has(event.turn_id);
      resumeController.clearResumeTurnIdIfMatches(event.turn_id);

      if (event.bot_id !== selectedBotRef.current || !eventTargetsDisplayedThread(event.bot_id, event.session_id)) {
        if (isAgentPending) {
          deletePendingTurn(event.bot_id, event.turn_id);
          bumpPendingTurns();
        }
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
      if (!isSingleResume && !isAgentPending && !ownsHttpStream && !ownsProjection) {
        // No match yet — the event may have arrived before loadRecentHistory
        // set the resume refs.  Buffer it so it can be replayed later.
        if (isStreamingRef.current || isLoadingRef.current) {
          chatTrace("[ChatUI] Buffering unmatched turn_complete:", event.turn_id);
          bufferedTurnCompleteRef.current.push(event);
        }
        // Keep turnToMessageId cached so post-stream tool events that lack
        // trigger_message_id still resolve.
        return;
      }

      if (isSingleResume) {
        resumeController.setResumeTurnId(null);
      }
      if (isAgentPending) {
        deletePendingTurn(event.bot_id, event.turn_id);
        bumpPendingTurns();
      }
      // Keep turnToMessageId cached for the rest of the session: bridge.py
      // emits tool events without trigger_message_id, so late events for
      // this turn still need the cached mapping to land in the right bucket.
      // The mapping is bounded by total turns in the session and gets reset
      // in clearMessages on bot switch / history clear.

      // A local pending map can lag SSE or contain only this pane's turns.
      // Neither an empty map nor an old completion permits bot-wide teardown.
      const hasMorePending = resumeController.getResumeTurnId() !== null || botPending.size > 0 ||
        (useChatStore.getState().activeTurnsByBot[event.bot_id]?.length ?? 0) > 0 ||
        chatStreamRef.current.getStreamsForBot(event.bot_id).some(
          (stream) => stream.status === "streaming" && !streamMatchesTerminal(stream, event),
        );
      if (!hasMorePending) {
        resumeController.stopIfPollingForBot(event.bot_id);
        setIsStreaming(false);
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
      // it with the server row via fingerprint dedupe.
      const turnAborted = event.end_reason === "aborted" || event.status === "cancelled";

      // TASK-790: a turn that died upstream (bridge watchdog timeout, CLI
      // crash, provider dead-air) must NEVER end silently. The backend now
      // persists partial + a visible "⚠️ Turn failed" marker as the assistant
      // row and carries the same text on the wire (response_text) plus the raw
      // reason (error_text). Commit it locally here: the live-agent branch
      // below never refetches history, so without this the bubble just stops
      // mid-sentence with no error and no retry hint — the exact silent death
      // this fixes. The server row merges over this by id/fingerprint later.
      const turnFailed = !turnAborted && (
        event.status === "error" ||
        event.status === "timeout" ||
        event.end_reason === "upstream_error"
      );
      if (turnFailed) {
        const serverText = (event.response_text || "").trim();
        const errorNote = `⚠️ Turn failed${event.error_text ? ` — ${event.error_text}` : ""}. Resend or say "continue" to retry.`;
        const content = serverText || [turnPartialText, errorNote].filter(Boolean).join("\n\n");
        const fpHead = turnPartialText.slice(0, 128);
        const msgsNow = useChatStore.getState().getBotState(turnBot).messages;
        const assistantCopy = fpHead
          ? msgsNow.find(
              (m) => m.role === "assistant" && (m.content || "").trim().slice(0, 128) === fpHead,
            )
          : undefined;
        const serverId =
          typeof event.assistant_message_id === "string" && event.assistant_message_id.length > 0
            ? event.assistant_message_id
            : undefined;
        useChatStore.getState().upsertMessage(turnBot, {
          id: assistantCopy?.id ?? serverId ?? makeMessageId(),
          role: "assistant",
          content,
          timestamp: assistantCopy?.timestamp ?? new Date().toISOString(),
          ...(turnPartialReasoning ? { reasoning: turnPartialReasoning } : {}),
        });
      }

      // TASK-1267: every local commit for this turn resolves to ONE row (server
      // UUID → existing copy → fresh id). A reasoning-only Stop has no text to
      // fingerprint, so random ids here used to split one turn into 3 bubbles.
      const fallbackInput = (): TurnFallbackInput => ({
        messages: useChatStore.getState().getBotState(turnBot).messages,
        serverId: event.assistant_message_id,
        replyToMessageId: turnPairedUserMsgId,
        partialText: turnPartialText,
        partialReasoning: turnPartialReasoning,
        stopped: turnAborted,
        makeId: makeMessageId,
        now: () => new Date().toISOString(),
      });
      const abortedCommit = turnAborted ? buildTurnFallbackMessage(fallbackInput()) : null;
      if (abortedCommit) useChatStore.getState().upsertMessage(turnBot, abortedCommit);

      const streamDelivered = await deliveryCheck;
      // The operator left this pane during the wait. The message store is per
      // bot, not per thread, so any write now would land in the new pane; the
      // old thread reads its history when it is reopened.
      if (!stillOnTurnPane()) return;
      const isResumedTurn = isAgentBotRef.current && !streamDelivered;
      const fetchHistory = turnEndNeedsHistory({ delivered: streamDelivered, failed: turnFailed });
      chatTrace("[ChatUI] Turn complete: matched!", { isSingleResume, isAgentPending, isResumedTurn, streamDelivered, isAgent: isAgentBotRef.current, willFetchHistory: fetchHistory });
      if (fetchHistory) {
        chatTrace("[ChatUI] Turn complete: fetching history for response...");
        try {
          const bot = turnBot;
          const user = selectedUser;
          const histParams = new URLSearchParams({ botId: bot, limit: String(Math.max(5, botPending.size * 2 + 3)) });
          if (user) histParams.set("user_id", user);
          if (event.session_id) histParams.set("session_id", event.session_id);
          histParams.set("debug_scope", "1");
          const histRes = await fetch(`/api/chat/history?${histParams.toString()}`, { cache: "no-store" });
          if (histRes.ok) {
            const histPayload = await histRes.json();
            if (!stillOnTurnPane() || !eventTargetsDisplayedThread(bot, event.session_id)) return;
            const hist = normalizeHistoryPayload(histPayload);
            const scope = parseHistoryScope(histPayload);
            const current = useChatStore.getState().getBotState(bot).messages;
            // Recovered completions carry no reply text, so a failure commits a
            // generic note first. The saved reply says what really happened.
            const local = turnFailed && !event.response_text
              ? adoptSavedReply(current || [], hist.messages, event.assistant_message_id)
              : current || [];
            const merged = deduplicateMessages([...local, ...hist.messages]);
            useChatStore.getState().setMessages(bot, merged);
            useChatStore.getState().setPagination(bot, hist.hasMore, hist.oldestTimestamp);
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
        // the fetch failed), re-commit the captured partial text as a
        // local-assistant message so the response stays visible.  The next
        // history merge replaces it with the persisted server row via
        // fingerprint dedupe (same content, newer server timestamp).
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
  const handleSessionResetSse = useEffectEvent((e: Event) => {
    const event = (e as CustomEvent).detail as SessionResetEvent;
    clearPendingTurns(event.bot_id);
    bumpPendingTurns();
    if (event.bot_id !== selectedBotRef.current) return;
    resumeController.setResumeTurnId(null);
    resumeController.stopIfPollingForBot(event.bot_id);
    bufferedTurnCompleteRef.current = bufferedTurnCompleteRef.current.filter(
      (buffered) => buffered.bot_id !== event.bot_id,
    );
    setIsStreaming(false);
    setIsLoading(false);
    setPendingActivityByMessageId({});
  });

  useEffect(() => {
    const onTurnComplete = (e: Event) => { void handleTurnCompleteSse(e); };
    const onSessionReset = (e: Event) => { handleSessionResetSse(e); };
    window.addEventListener("app:turn-complete", onTurnComplete);
    window.addEventListener("app:session-reset", onSessionReset);
    return () => {
      window.removeEventListener("app:turn-complete", onTurnComplete);
      window.removeEventListener("app:session-reset", onSessionReset);
    };
  }, []);
}
