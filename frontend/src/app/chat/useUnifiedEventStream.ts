"use client";

import { handleMessagesRemoved } from "./history/messagesRemoved";
import { useEffect } from "react"; import { noteLiveTurnEvent } from "../avatar/emotes/livePhase";
import { resumeGapMs } from "./history/longGapRecovery"; import { applyResponseAudioEvent, noteTurnPrompt } from "./responseAudio/responseAudioStore";
import { createSseResumeLifecycle, firstConnectReplayPending, firstConnectSinceQuery } from "./stream/sseResumeLifecycle";
import { threadScopeKey, useThreadStore } from "./threads/useThreadStore";
import { useChatStore } from "./useChatStore";
import { releaseStopSweptSteer } from "./turns/steerReplyOrder";
import { useQueuedSteers } from "./turns/queuedSteers";
import { useAvatarStore } from "../useAvatarStore";
import { chatDebug } from "./chatDebug";
import { commitServerOriginatedTurn, forgetTurnAssistantAuthor, handleTurnStart } from "./commitServerOriginatedTurn";
import { resolveAndCacheTurnMessageId } from "./resolveTurnMessageId";
import { applyTurnCompleteMetadata } from "./turns/graftTurnCompleteMetadata";
import { getSseConsumerId } from "./stream/sseConsumerId";
import { isServerOutage } from "../notifications/serverOutage";
import { recordResumeCursor, resumeQuery, seedResumeCursors } from "./stream/resumeCursor";
import { liteGate, interruptPromotions, onLiteHello, resetLitePromotion } from "./stream/litePromotion";
import { liteQuery, useLiteStreamKey } from "./stream/useLiteStreamKey";
import { litePromotionDeps } from "./stream/litePromotionDeps";
import { admitUnifiedEvent } from "./stream/unifiedEventAdmission";
import { cleanupCompletedTurnProjection } from "./turnLifecycleCleanup";
import { clearLiveReasoning, publishLiveReasoning } from "./reasoning/liveReasoningFeed";
import { completeLiveTurnUsage, publishLiveTurnUsage } from "./usage/liveTurnUsage";
import { clearLiveUpstreamStatus } from "./status/liveUpstreamStatus";
import { parseTurnUsageEvent } from "./usage/turnUsageEvent";
import { publishBalanceUpdate } from "./usage/balanceEvents";
import { eventTargetsDisplayedThread } from "./threads/currentDisplayedThread";
import { handleSessionResumed } from "./threads/sessionResumptionEvents";
import { useExternalTurnRegistry } from "./threads/externalTurnRegistry";
import { handleToolEnd, handleToolExecuting, handleToolStart, handleToolAwaitResult, handleLlmResponse } from "./unifiedToolEventHandlers";
import { handleInterBotDelivery } from "./unifiedInterBotDeliveryHandler";
import { handleSteerMessage, type SteerMessageEvent } from "./unifiedSteerMessageHandler";
import { handleToolApprovalRequired, handleApprovalResolved, handleToolApprovalPersistFailed, handleToolPreapproved } from "./unifiedApprovalHandlers";
import { handleUpstreamStatus } from "./unifiedUpstreamStatusHandler";
import { handleSessionReset } from "./unifiedSessionResetHandler";
import { handleSubagentDone, handleSubagentProgress, handleSubagentStarted } from "./unifiedSubagentHandlers";
export { handleSessionReset, SESSION_RESET_SETTLE_MS } from "./unifiedSessionResetHandler";
import { relayWindowFrame } from "./stream/windowRelays";
import type {
  ToolStartEvent,
  ToolExecutingEvent,
  ToolEndEvent,
  FileChangedEvent,
  TurnStartEvent,
  TurnCompleteEvent,
  TurnUsageEvent,
  SessionResetEvent,
  ToolAwaitResultEvent,
  ToolAwaitResolvedEvent,
  QuestionAnsweredEvent,
  TextDeltaEvent,
  ReasoningDeltaEvent,
  ToolApprovalRequiredEvent,
  ApprovalResolvedEvent,
  ToolApprovalPersistFailedEvent,
  ToolPreapprovedEvent,
  SubagentStartedEvent,
  SubagentProgressEvent,
  SubagentDoneEvent, InterBotDeliveryEvent, UpstreamStatusEvent,
} from "./unifiedEventTypes";

// Event types live in ./unifiedEventTypes (extracted to keep this file within
// the chat-module line budget). Re-exported so existing importers are unchanged.
export type {
  ToolStartEvent,
  ToolExecutingEvent,
  ToolEndEvent,
  FileChangedEvent,
  TurnStartEvent,
  TurnCompleteEvent,
  TurnUsageEvent,
  SessionResetEvent,
  ToolAwaitResultEvent,
  ToolAwaitResolvedEvent,
  QuestionAnsweredEvent,
  TextDeltaEvent,
  ToolApprovalRequiredEvent,
  ApprovalResolvedEvent,
  ToolPreapprovedEvent,
} from "./unifiedEventTypes";

export interface UseUnifiedEventStreamOptions {
  /** All bot IDs to subscribe to (multi-bot SSE). */
  botIds: string[];
  userId: string;
  enabled: boolean;
}

// ---- Store handlers --------------------------------------------------------

export function handleFileChanged(event: FileChangedEvent): void {
  if (!event.bot_id || !event.turn_id || !event.summary?.files?.length) return;
  // file_changed carries the same server-authoritative trigger id as turn_start.
  // Cache it here too: if turn_start was missed during an SSE reconnect, this
  // event is the last reliable chance to map the completed turn to its inline
  // assistant row before turn_complete arrives.
  resolveAndCacheTurnMessageId(event.bot_id, event.turn_id, event.trigger_message_id);
  useChatStore.getState().setLiveChangedFiles(
    event.bot_id,
    event.turn_id,
    event.summary,
    // Client receive time, not server event.ts: hydration compares this with its
    // own client-side request start, so both sides must use the same clock.
    Date.now() / 1000,
  );
}

export function handleTextDelta(event: TextDeltaEvent): void {
  // TASK-286: a refreshed/secondary client recovers the response TEXT from the
  // unified stream (the HTTP body that originally carried it died on refresh).
  // Splice the delta into partialResponseByUserMsgId at its offset; useInFlightTurn
  // prefers a live HTTP stream's content when one exists, so the originating tab
  // is unaffected — this only drives tabs with no live stream.
  if (!event.bot_id || !event.delta || useChatStore.getState().turnCompletions[`${event.bot_id}:${event.turn_id}`]) return;
  const store = useChatStore.getState();
  // Single source of truth for turn->user-message routing (also caches the
  // mapping so later deltas/tools for this turn keep landing on the same
  // bucket after the HTTP stream closes). trigger_message_id is a canonical
  // UUID; the candidate fallback covers no-trigger bridge events / pre-history
  // arrivals. Was an inline copy of the same chain before P3 collapsed it.
  const { umId } = resolveAndCacheTurnMessageId(
    event.bot_id,
    event.turn_id,
    event.trigger_message_id,
  );
  store.mergePartialResponse(event.bot_id, umId, event.text_offset, event.delta);
}

function handleReasoningDelta(event: ReasoningDeltaEvent): void {
  // TASK-506: a refreshed/secondary tab keeps the reasoning ("thinking") lane
  // GROWING live from the unified stream. resumeScan seeds the prefix from
  // turn_logs.reasoning; these deltas splice on top at their absolute
  // reasoning_offset. Without this the lane froze at the seed until
  // turn_complete (only a manual "Refresh from DB" re-seed advanced it).
  if (!event.bot_id || !event.delta || useChatStore.getState().turnCompletions[`${event.bot_id}:${event.turn_id}`]) return;
  const store = useChatStore.getState();
  const { umId } = resolveAndCacheTurnMessageId(
    event.bot_id,
    event.turn_id,
    event.trigger_message_id,
  );
  store.mergePartialReasoning(event.bot_id, umId, event.reasoning_offset, event.delta);
  const reasoning = store.getBotState(event.bot_id).partialReasoningByUserMsgId[umId] || "";
  publishLiveReasoning({
    botId: event.bot_id,
    userMessageId: umId,
    turnId: event.turn_id,
    reasoning,
    updatedAt: Number.isFinite(event.ts) ? event.ts * 1000 : Date.now(),
  });
}

export function handleToolAwaitResolved(event: ToolAwaitResolvedEvent): void {
  // Mirror the originating tab's optimistic clear so every other open
  // window stops showing the picker.  The activity card itself can render
  // an "answered" / "skipped" / "abandoned" affordance later if useful;
  // the immediate UX requirement is "the picker goes away."
  if (!event.bot_id || !event.tool_use_id) return;
  recordResolvedQuestion(event.bot_id, event.tool_use_id, event.status, event.answer, event.turn_id);
  useChatStore.getState().clearPendingQuestion(event.bot_id, {
    toolUseId: event.tool_use_id,
  });
}

/** TASK-3306: keep how a question closed, so the docked picker can tell an
 *  answer (here or elsewhere) from a question that expired under the user. */
function recordResolvedQuestion(
  botId: string, toolUseId: string, status: string, answer?: string | null, turnId?: string | null,
): void {
  const store = useChatStore.getState();
  const pending = store.pendingQuestionsByBot[botId]?.[toolUseId];
  const known = store.resolvedQuestionsByBot[botId]?.[toolUseId];
  // Recorded even before hydration has loaded the row (a reload), so an
  // in-flight snapshot can't reopen it; a richer record of the same close wins.
  if (known?.status === status) return;
  store.setResolvedQuestion(botId, {
    toolUseId, turnId: pending?.turnId ?? known?.turnId ?? turnId ?? null, status,
    arguments: pending?.arguments ?? known?.arguments ?? null, answer: answer ?? known?.answer ?? null,
  });
}

export function handleQuestionAnswered(event: QuestionAnsweredEvent): void {
  // TASK-269: another tab (or this user elsewhere) answered the question —
  // clear the picker everywhere.  The continuation turn shows up on its own
  // via the normal turn_start/turn_complete flow.
  if (!event.bot_id || !event.question_id) return;
  recordResolvedQuestion(event.bot_id, event.question_id, "answered", event.answer, event.turn_id);
  useChatStore.getState().clearPendingQuestion(event.bot_id, {
    toolUseId: event.question_id,
  });
}

export function handleTurnComplete(event: TurnCompleteEvent): void {
  const store = useChatStore.getState();
  if (store.turnCompletions[`${event.bot_id}:${event.turn_id}`]) return;
  const mappedUserMessageId = store.getBotState(event.bot_id).turnToMessageId[event.turn_id];
  completeLiveTurnUsage({
    botId: event.bot_id, turnId: event.turn_id, userMessageId: mappedUserMessageId,
    model: event.model, usage: event.token_usage, completedAt: event.ts * 1000,
  });
  // Clear the in-flight marker first so the bot bar can fall back to idle
  // even if the rest of this handler throws.
  store.removeActiveTurn(event.bot_id, event.turn_id);
  // TASK-1317: steers the ended run never confirmed can no longer be delivered.
  useQueuedSteers.getState().turnEnded(event.bot_id, event.turn_id);
  clearLiveReasoning(event.bot_id, event.turn_id);
  clearLiveUpstreamStatus(event.turn_id);

  // TASK-709: retire the external-turn registry entry for this thread. When
  // the finalizing turn targets a session NOT currently on screen, bump the
  // thread's unread counter so the thread switcher / bot rail can show a
  // "new activity" badge until the user opens that thread. Skip both when
  // session_id is null (backward-compat / reap path — nothing was
  // registered under a thread key in the first place).
  if (typeof event.session_id === "string" && event.session_id.length > 0) {
    const targetsDisplayed = eventTargetsDisplayedThread(event.bot_id, event.session_id);
    useExternalTurnRegistry.getState().completeExternalTurn(
      event.bot_id, event.session_id, event.turn_id,
      // TASK-790: failed turns bump unread too — a background thread dying
      // is at least as notable as one finishing.
      { bumpUnread: !targetsDisplayed && (event.status === "completed" || event.status === "error") },
    );
  }

  // TASK-269: a turn that ended by ASKING (end_reason="question") leaves its
  // question intentionally awaiting — the user answers it later (deferred
  // model), so DON'T clear it here. Only tear down a pending question when the
  // turn ended for some other reason (error/abort) and the question is stale.
  if (event.end_reason !== "question") {
    store.clearPendingQuestion(event.bot_id, { turnId: event.turn_id });
  }
  // Publish the canonical reply before metadata grafting and mounted finalizers
  // can clear the partial or launch a history fallback.
  commitServerOriginatedTurn(event, mappedUserMessageId);
  // Record the completion + graft per-turn metadata (token usage + TASK-661
  // changed files) onto this turn's assistant message. Extracted to keep this
  // hook within the chat line budget (see graftTurnCompleteMetadata.ts).
  const metadataGrafted = applyTurnCompleteMetadata(event);
  // Retire the drawer only after the inline destination exists. If completion
  // beat the assistant commit, useChatStreamSync carries the ledger metadata
  // into that row and clears the transient copy immediately afterward.
  if (metadataGrafted) store.clearLiveChangedFiles(event.bot_id, event.turn_id);
  // Mounted finalizers may now safely capture and retire the resume cache.
  window.dispatchEvent(new CustomEvent("app:turn-complete", { detail: event }));
  forgetTurnAssistantAuthor(event.bot_id, event.turn_id);

  // Retire any resume projection that a component-local pending map missed.
  cleanupCompletedTurnProjection(event.bot_id, event.turn_id, mappedUserMessageId);
  // Trigger avatar animation if one was chosen for this turn
  if (event.animation) {
    useAvatarStore.getState().triggerAnimation(event.animation);
  }
}

// ---- Global SSE state (survives Fast Refresh module re-evaluation) ----------

// A visible, OPEN stream with no event or heartbeat for this long is presumed
// dead and force-reconnected (consumer-group replay recovers missed events).
// 3× the server's 15s heartbeat interval tolerates one delayed/lost beat.
const SSE_IDLE_TIMEOUT_MS = 45_000;

interface SseState {
  es: EventSource | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  watchdogTimer: ReturnType<typeof setInterval> | null;
  attempt: number;
  wasHidden: boolean;
  hiddenAt: number | null;
  disconnectedAt: number | null;
  pendingGapMs: number;
  lastActivityAt: number;
  /** The params key for the current connection — lets us detect when we need a real reconnect */
  paramsKey: string;
  /** Set by the resume lifecycle on the first hello (TASK-3181). */
  connectedOnce?: boolean;
}

// Store on window so it persists across Fast Refresh (module re-eval resets module vars)
const _global = typeof window !== "undefined" ? window as unknown as Record<string, unknown> : {} as Record<string, unknown>;
const _sseState: SseState = (_global.__bawthubSseState as SseState) || (_global.__bawthubSseState = {
  es: null,
  reconnectTimer: null,
  watchdogTimer: null,
  attempt: 0,
  wasHidden: typeof document !== "undefined" && document.visibilityState === "hidden",
  hiddenAt: typeof document !== "undefined" && document.visibilityState === "hidden" ? Date.now() : null,
  disconnectedAt: null,
  pendingGapMs: 0,
  lastActivityAt: Date.now(),
  paramsKey: "",
});
// Dev Fast Refresh keeps this window-scoped object from the previous module
// version; migrate newly-added fields instead of waiting for a hard reload.
_sseState.hiddenAt ??= _sseState.wasHidden ? Date.now() : null;
_sseState.disconnectedAt ??= null; _sseState.pendingGapMs ??= 0;

// Late-bound handler indirection.  The EventSource listener registered on the
// first connect captures function references at registration time.  Because
// the SSE state above is preserved across Fast Refresh, that listener keeps
// calling the ORIGINAL handler closures even after the module re-evaluates
// with new code — silently masking any fix until a real reconnect happens.
//
// To make handler edits visible immediately, we route every dispatch through
// a window-pinned dispatch table that gets reassigned on every module eval.
// The listener calls `_liveHandlers.toolStart(data)` — always the latest
// version, no reconnect required.
interface LiveHandlers {
  toolStart: (e: ToolStartEvent) => void;
  toolEnd: (e: ToolEndEvent) => void;
  toolExecuting: (e: ToolExecutingEvent) => void;
  fileChanged: (e: FileChangedEvent) => void;
  turnStart: (e: TurnStartEvent) => void;
  turnComplete: (e: TurnCompleteEvent) => void;
  sessionReset: (e: SessionResetEvent) => void;
  sessionResumed: (e: unknown) => void;
  toolAwaitResult: (e: ToolAwaitResultEvent) => void;
  toolAwaitResolved: (e: ToolAwaitResolvedEvent) => void;
  questionAnswered: (e: QuestionAnsweredEvent) => void;
  textDelta: (e: TextDeltaEvent) => void;
  reasoningDelta: (e: ReasoningDeltaEvent) => void;
  toolApprovalRequired: (e: ToolApprovalRequiredEvent) => void;
  approvalResolved: (e: ApprovalResolvedEvent) => void;
  toolApprovalPersistFailed: (e: ToolApprovalPersistFailedEvent) => void;
  toolPreapproved: (e: ToolPreapprovedEvent) => void;
  subagentStarted: (e: SubagentStartedEvent) => void;
  subagentProgress: (e: SubagentProgressEvent) => void;
  subagentDone: (e: SubagentDoneEvent) => void;
  interBotDelivery: (e: InterBotDeliveryEvent) => void;
  steerMessage: (e: SteerMessageEvent) => void;
  upstreamStatus: (e: UpstreamStatusEvent) => void;
}
const _liveHandlers: LiveHandlers =
  (_global.__bawthubLiveHandlers as LiveHandlers) ||
  (_global.__bawthubLiveHandlers = {
    toolStart: () => {},
    toolEnd: () => {},
    toolExecuting: () => {},
    fileChanged: () => {},
    turnStart: () => {},
    turnComplete: () => {},
    sessionReset: () => {},
    sessionResumed: () => {},
    toolAwaitResult: () => {},
    toolAwaitResolved: () => {},
    questionAnswered: () => {},
    textDelta: () => {},
    reasoningDelta: () => {},
    toolApprovalRequired: () => {},
    approvalResolved: () => {},
    toolApprovalPersistFailed: () => {},
    toolPreapproved: () => {},
    subagentStarted: () => {},
    subagentProgress: () => {},
    subagentDone: () => {},
    interBotDelivery: () => {},
    steerMessage: () => {},
    upstreamStatus: () => {},
  });
// Reassign on every module evaluation so HMR picks up handler edits without a
// page reload.  This is the same module reference the listener closes over,
// so the property reads at dispatch time always see the current functions.
_liveHandlers.toolStart = handleToolStart;
_liveHandlers.toolEnd = handleToolEnd;
_liveHandlers.toolExecuting = handleToolExecuting;
_liveHandlers.fileChanged = handleFileChanged;
_liveHandlers.turnStart = handleTurnStart;
_liveHandlers.turnComplete = handleTurnComplete;
_liveHandlers.sessionReset = handleSessionReset;
_liveHandlers.sessionResumed = handleSessionResumed;
_liveHandlers.toolAwaitResult = handleToolAwaitResult;
_liveHandlers.toolAwaitResolved = handleToolAwaitResolved;
_liveHandlers.questionAnswered = handleQuestionAnswered;
_liveHandlers.textDelta = handleTextDelta;
_liveHandlers.reasoningDelta = handleReasoningDelta;
_liveHandlers.toolApprovalRequired = handleToolApprovalRequired;
_liveHandlers.approvalResolved = handleApprovalResolved;
_liveHandlers.toolApprovalPersistFailed = handleToolApprovalPersistFailed;
_liveHandlers.toolPreapproved = handleToolPreapproved;
_liveHandlers.subagentStarted = handleSubagentStarted;
_liveHandlers.subagentProgress = handleSubagentProgress;
_liveHandlers.subagentDone = handleSubagentDone;
_liveHandlers.interBotDelivery = handleInterBotDelivery;
_liveHandlers.steerMessage = handleSteerMessage;
_liveHandlers.upstreamStatus = handleUpstreamStatus;

/** Production event dispatcher, shared by EventSource and protocol regression tests. */
export function dispatchUnifiedEvent(rawData: string, userId?: string, opts: { fromBuffer?: boolean } = {}): void {
  let parsed: unknown;
  try {
    const data = JSON.parse(rawData);
    parsed = data;
    // TASK-3497 lite mode, before admission so a buffered frame is admitted,
    // deduped and cursor-recorded exactly once, when it drains. A pinned
    // stream's cursor doesn't advance in the finally below.
    if (liteGate(rawData, data, opts.fromBuffer)) return;
    // TASK-1095: one admission gate before ANY logging/store work — terminal
    // projection drop, replay dedupe, and flood breaker (see module doc).
    if (!admitUnifiedEvent(data, (botId, turnId) => !!useChatStore.getState().turnCompletions[`${botId}:${turnId}`])) return;

    // Dispatch via the late-bound handler table (defined at module
    // top-level) so HMR-edited handlers take effect without forcing
    // an SSE reconnect.  See `_liveHandlers` for the rationale.
    if (relayWindowFrame(data)) return;
    noteLiveTurnEvent(data); noteTurnPrompt(data);
    if (data?._type === "tool_event") {
      chatDebug("sse", data.bot_id ?? "global", { event: data.event, tool: data.tool_name, callId: data.call_id, turnId: data.turn_id });
      if (data.event === "tool_start") _liveHandlers.toolStart(data as ToolStartEvent);
      else if (data.event === "tool_end") _liveHandlers.toolEnd(data as ToolEndEvent);
      else if (data.event === "tool_executing") _liveHandlers.toolExecuting(data as ToolExecutingEvent);
    } else if (data?._type === "steer_lifecycle") {
      useQueuedSteers.getState().lifecycle(data);
      if (data.state === "cancelled" && data.proof === "stop_sweep" && data.bot_id && data.message_id) {
        releaseStopSweptSteer(data.bot_id, data.message_id);
      }
    }
    else if (data?._type === "file_changed") {
      chatDebug("sse", data.bot_id ?? "global", { event: "file_changed", turnId: data.turn_id, path: data.file?.path });
      _liveHandlers.fileChanged(data as FileChangedEvent);
    } else if (data?._type === "text_delta") {
      chatDebug("chunk", data.bot_id ?? "global", { event: "text_delta", turnId: data.turn_id, offset: data.text_offset, len: (data.delta || "").length });
      _liveHandlers.textDelta(data as TextDeltaEvent);
    } else if (data?._type === "reasoning_delta") {
      chatDebug("chunk", data.bot_id ?? "global", { event: "reasoning_delta", turnId: data.turn_id, offset: data.reasoning_offset, len: (data.delta || "").length });
      _liveHandlers.reasoningDelta(data as ReasoningDeltaEvent);
    } else if (data?._type === "turn_start") {
      chatDebug("sse", data.bot_id ?? "global", { event: "turn_start", turnId: data.turn_id });
      _liveHandlers.turnStart(data as TurnStartEvent);
    } else if (data?._type === "turn_usage") {
      chatDebug("sse", data.bot_id ?? "global", { event: "turn_usage", turnId: data.turn_id, resident: data.token_usage?.resident_tokens });
      const liveUsage = parseTurnUsageEvent(data as TurnUsageEvent);
      if (liveUsage) publishLiveTurnUsage(liveUsage);
    } else if (data?._type === "turn_complete") {
      // Apply account credit before the chat handler de-duplicates a local turn.
      publishBalanceUpdate(data.balance_update);
      chatDebug("sse", data.bot_id ?? "global", { event: "turn_complete", turnId: data.turn_id, status: data.status, animation: data.animation });
      _liveHandlers.turnComplete(data as TurnCompleteEvent);
    } else if (data?._type === "thread_switched") {
      // TASK-257: a /new (or explicit session reset) rotated this
      // bot's durable thread server-side. Deterministic signal — no
      // text-matching "/new", no turn_complete ordering dependence.
      // Continuous views need nothing (the new thread IS the tail);
      // refresh the conversation list only if it's already loaded so
      // the switcher shows the fresh thread without a reopen.
      chatDebug("sse", data.bot_id ?? "global", {
        event: "thread_switched",
        newSessionId: data.new_session_id,
        source: data.source,
      });
      const evUser = (typeof data.user_id === "string" && data.user_id) || userId || null;
      if (
        data.bot_id &&
        useThreadStore.getState().loadedBots[threadScopeKey(data.bot_id, evUser)]
      ) {
        void useThreadStore.getState().hydrateThreads(data.bot_id, evUser, { force: true });
      }
    } else if (data?._type === "session_updated") {
      // TASK-3174: a thread row changed elsewhere (generated title, or a
      // rename/archive/delete in another window). Patch the cached list.
      const evUser = (typeof data.user_id === "string" && data.user_id) || userId || null;
      if (data.bot_id && data.session && typeof data.session.id === "string") {
        useThreadStore.getState().applySessionUpdate(data.bot_id, evUser, data.session);
      }
    } else if (data?._type === "messages_removed") handleMessagesRemoved(data); else if (data?._type === "session_resumed") _liveHandlers.sessionResumed(data); else if (data?._type === "response_audio") applyResponseAudioEvent(data);
    else if (data?._type === "session_reset") {
      chatDebug("sse", data.bot_id ?? "global", { event: "session_reset", sessionKey: data.session_key, hadSession: data.had_session, provider: data.provider });
      _liveHandlers.sessionReset(data as SessionResetEvent);
    } else if (data?._type === "tool_await_result") {
      chatDebug("sse", data.bot_id ?? "global", { event: "tool_await_result", toolUseId: data.tool_use_id, turnId: data.turn_id });
      _liveHandlers.toolAwaitResult(data as ToolAwaitResultEvent);
    } else if (data?._type === "question_answered") {
      chatDebug("sse", data.bot_id ?? "global", { event: "question_answered", questionId: data.question_id });
      _liveHandlers.questionAnswered(data as QuestionAnsweredEvent);
    } else if (data?._type === "tool_await_resolved") {
      chatDebug("sse", data.bot_id ?? "global", { event: "tool_await_resolved", toolUseId: data.tool_use_id, status: data.status });
      _liveHandlers.toolAwaitResolved(data as ToolAwaitResolvedEvent);
    } else if (data?._type === "tool_approval_required") {
      chatDebug("sse", data.bot_id ?? "global", { event: "tool_approval_required", requestId: data.request_id, tool: data.tool_name, turnId: data.turn_id });
      _liveHandlers.toolApprovalRequired(data as ToolApprovalRequiredEvent);
    } else if (data?._type === "tool_approval_persist_failed") {
      chatDebug("sse", data.bot_id ?? "global", { event: "tool_approval_persist_failed", requestId: data.request_id, tool: data.tool_name });
      _liveHandlers.toolApprovalPersistFailed(data as ToolApprovalPersistFailedEvent);
    } else if (data?._type === "approval_resolved") {
      chatDebug("sse", data.bot_id ?? "global", { event: "approval_resolved", requestId: data.request_id, status: data.status });
      _liveHandlers.approvalResolved(data as ApprovalResolvedEvent);
    } else if (data?._type === "tool_preapproved") {
      chatDebug("sse", data.bot_id ?? "global", { event: "tool_preapproved", toolUseId: data.tool_use_id, turnId: data.turn_id });
      _liveHandlers.toolPreapproved(data as ToolPreapprovedEvent);
    } else if (data?._type === "subagent_started") {
      chatDebug("sse", data.bot_id ?? "global", { event: "subagent_started", taskId: data.task_id, toolUseId: data.tool_use_id });
      _liveHandlers.subagentStarted(data as SubagentStartedEvent);
    } else if (data?._type === "subagent_progress") {
      chatDebug("sse", data.bot_id ?? "global", { event: "subagent_progress", taskId: data.task_id, lastTool: data.last_tool_name });
      _liveHandlers.subagentProgress(data as SubagentProgressEvent);
    } else if (data?._type === "subagent_done") {
      chatDebug("sse", data.bot_id ?? "global", { event: "subagent_done", taskId: data.task_id, status: data.status });
      _liveHandlers.subagentDone(data as SubagentDoneEvent);
    } else if (data?._type === "steer_message") {
      _liveHandlers.steerMessage(data as SteerMessageEvent);
    } else if (data?._type === "inter_bot_delivery") {
      window.dispatchEvent(new CustomEvent("app:inter-bot-delivery", { detail: data }));
      chatDebug("sse", data.bot_id ?? "global", { event: "inter_bot_delivery", deliveryId: data.delivery_id, status: data.status });
      _liveHandlers.interBotDelivery(data as InterBotDeliveryEvent);
    } else if (data?._type === "llm_response") handleLlmResponse(data); // TASK-2110: idempotent store merge
    else if (data?._type === "upstream_status") {
      chatDebug("sse", data.bot_id ?? "global", { event: "upstream_status", turnId: data.turn_id, state: data.state, transport: data.transport });
      _liveHandlers.upstreamStatus(data as UpstreamStatusEvent);
    }
  } catch (error) {
    console.warn("[chat] unified event dispatch failed", error);
  } finally { recordResumeCursor(parsed); } // Advance even after replay drops or handler failures.
}

// ---- Hook ------------------------------------------------------------------

/**
 * Single app-level SSE connection. Writes tool events directly to the
 * Zustand store so any component (chat, voice, etc.) can read them.
 * Call this ONCE at the app layout level.
 *
 * The EventSource is stored at module level so Fast Refresh (which re-runs
 * effects) doesn't tear down a healthy connection.
 */
export function useUnifiedEventStream({
  botIds,
  userId,
  enabled,
}: UseUnifiedEventStreamOptions): void {
  // Stable serialized key so the effect only re-runs when the actual set of bots changes
  const botIdsKey = (botIds ?? []).slice().sort().join(",");
  // Without an identity, keep the same connection for global configuration
  // events only. Never invent a user to subscribe to turns. A user with no bots
  // yet (fresh install) still subscribes, for their system events (TASK-2520).
  const liteKey = useLiteStreamKey();
  const scopeKey = userId ? JSON.stringify([botIdsKey, userId, liteKey]) : "config-only";

  useEffect(() => {
    if (!enabled) return;

    const [streamBotIdsKey, streamUserId, streamLiteKey]: [string, string, string] = scopeKey === "config-only"
      ? ["", "", ""] : JSON.parse(scopeKey) as [string, string, string];
    if (!streamLiteKey) resetLitePromotion();
    const st = _sseState;
    const consumerId = getSseConsumerId();
    const newParamsKey = `${scopeKey}|${consumerId}`;

    // If the connection is alive and params haven't changed, skip (Fast Refresh path)
    if (st.es && st.es.readyState !== EventSource.CLOSED && st.paramsKey === newParamsKey) {
      return; // keep existing connection
    }

    // Params changed or no live connection — tear down old and rebuild
    st.es?.close(); st.es = null;
    if (st.reconnectTimer) { clearTimeout(st.reconnectTimer); st.reconnectTimer = null; }
    if (st.watchdogTimer) { clearInterval(st.watchdogTimer); st.watchdogTimer = null; }
    st.paramsKey = newParamsKey;
    st.attempt = 0;

    let cancelled = false;

    const markActivity = () => {
      st.lastActivityAt = Date.now();
    };

    const scheduleReconnect = (immediate = false) => {
      if (cancelled || st.reconnectTimer) return;
      if (scopeKey !== "config-only") useChatStore.getState().setSseStatus("reconnecting");
      const delay = immediate ? 120 : Math.min(1000 * Math.pow(2, st.attempt), 30_000);
      if (!immediate) st.attempt++;
      st.reconnectTimer = setTimeout(() => {
        st.reconnectTimer = null;
        connect();
      }, delay);
    };

    const { forceReconnect, onVisibilityChange, onPageShow, onOnline, onFocus, noteDropped, resyncAfterHello, onSinceReplay } =
      createSseResumeLifecycle(st, () => cancelled, scheduleReconnect);

    const connect = () => {
      if (cancelled) return;
      interruptPromotions(); // TASK-3497: a new connection replays from the pins

      const sinceQuery = scopeKey === "config-only" ? "" : firstConnectSinceQuery(st);
      const url = scopeKey === "config-only"
        ? `/api/chat/proxy/v1/ws?config_only=true&consumer_id=${encodeURIComponent(consumerId)}`
        : `/api/chat/proxy/v1/ws?${streamBotIdsKey.split(",").filter(Boolean).map((id) => `bot_id=${encodeURIComponent(id)}&`).join("")}` +
          `user_id=${encodeURIComponent(streamUserId)}` +
          `&consumer_id=${encodeURIComponent(consumerId)}` + liteQuery(streamLiteKey) + resumeQuery() + sinceQuery;

      markActivity();
      st.es = new EventSource(url);

      st.es.addEventListener("hello", (e: MessageEvent) => {
        st.attempt = 0;
        const now = Date.now();
        const gapMs = resumeGapMs(st.pendingGapMs, st.disconnectedAt, now);
        st.pendingGapMs = 0;
        st.disconnectedAt = null;
        markActivity();
        const helloData = JSON.parse(e.data);
        chatDebug("sse", "global", { action: "connected", ...helloData });
        if (scopeKey === "config-only") {
          window.dispatchEvent(new CustomEvent("app:bot-config-connected", { detail: helloData }));
        } else {
          useChatStore.getState().setSseStatus("connected");
          if (streamLiteKey && Array.isArray(helloData.lite_focus)) onLiteHello(helloData, litePromotionDeps(streamUserId));
          window.dispatchEvent(new CustomEvent("app:sse-connected", { detail: helloData }));
        }
        if (scopeKey !== "config-only") seedResumeCursors(helloData.positions);
        // A restarted app (new boot_id) gets the same authoritative rebase as an uncovered reconnect.
        if (resyncAfterHello(gapMs, /* last: stream recovery before feature refetch */ !isServerOutage() && scopeKey !== "config-only" && (firstConnectReplayPending(helloData, sinceQuery !== "", now) || (sinceQuery === "" && helloData.replay_verdict === true)), scopeKey === "config-only" ? undefined : helloData.boot_id)) window.dispatchEvent(new CustomEvent("app:sse-long-gap", { detail: { gapMs, userId: streamUserId } }));
      });

      // TASK-3181/3691: gapless verdict per connection; uncovered reconnect rebases from the DB.
      st.es.addEventListener("since_replay", (e: MessageEvent) => { markActivity(); const resync = onSinceReplay(e.data); if (resync && resync.reason !== "connect") window.dispatchEvent(new CustomEvent("app:sse-long-gap", { detail: { gapMs: resync.gapMs, userId: streamUserId } })); });

      // Server emits a named heartbeat every 15s (event_stream.py). Unlike SSE
      // comments, EventSource surfaces it — it is the only liveness proof a
      // quiet stream has, and what lets the watchdog below catch a socket a
      // proxy hop left open after the upstream died.
      st.es.addEventListener("heartbeat", () => markActivity());

      st.es.addEventListener("event", (e: MessageEvent) => {
        markActivity(); dispatchUnifiedEvent(e.data, streamUserId);
      });

      st.es.onerror = (err) => {
        chatDebug("sse", "global", { action: "error", attempt: st.attempt + 1 });
        if (!pageHidden) console.warn("[SSE] Connection error, reconnecting (attempt", st.attempt + 1, ")", err); // page exit aborts the stream
        window.dispatchEvent(new CustomEvent("app:sse-error", { detail: { attempt: st.attempt + 1 } }));
        if (st.disconnectedAt === null) st.disconnectedAt = Date.now(); noteDropped();
        st.es?.close(); st.es = null;
        scheduleReconnect(false);
      };
    };

    let pageHidden = false; const onPageHide = () => { pageHidden = true; };
    const onPageShowTracked = () => { pageHidden = false; onPageShow(); };
    document.addEventListener("visibilitychange", onVisibilityChange); window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShowTracked);
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", onFocus);

    st.watchdogTimer = setInterval(() => {
      if (cancelled) return;
      if (document.visibilityState !== "visible") return;
      if (!st.es || st.es.readyState !== EventSource.OPEN) return;

      const idleMs = Date.now() - st.lastActivityAt;
      if (idleMs > SSE_IDLE_TIMEOUT_MS) {
        forceReconnect("idle timeout");
      }
    }, 15_000);

    connect();

    return () => {
      cancelled = true;
      // Only remove listeners — do NOT close the EventSource.
      // The module-level state keeps it alive across Fast Refresh.
      if (st.watchdogTimer) { clearInterval(st.watchdogTimer); st.watchdogTimer = null; }
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide); window.removeEventListener("pageshow", onPageShowTracked);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onFocus);
    };
  }, [scopeKey, enabled]);
}
