/**
 * ChatStreamContext → store projection.  When ChatUI mounts (or the
 * selected bot's streams change), project the context's accumulated stream
 * data into the per-bot Zustand store so rendering works identically to the
 * old inline approach: user upsert on stream start, assistant commit once
 * at terminal status, per-stream error bubbles, pending-activity sync, and
 * the all-streams-finished completion path (clearStream + turn-log check
 * that either enters resume mode for still-running turns or fully clears
 * the streaming flags).
 *
 * The messages ref mirror moved here with its only consumers (the
 * completion path reads messagesRef.current inside an async closure that
 * outlives the effect run).
 *
 * Extracted verbatim from ChatUI.tsx (TASK-193 phase 6).  The only deltas
 * are exhaustive-deps completions with identity-stable values (the
 * isAgentBotRef ref, the useMemo([])-stable resume controller, and the
 * useState setters), which cannot change effect re-run behavior.
 */
import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import {
  useChatStore,
  type Message,
  type MessageAttachment,
  type TokenUsage,
} from "../useChatStore";
import type { ChangedFilesSummary } from "../changedFiles/types";
import { fetchTurnLogsWithFallback, isPendingTurn } from "../turnLogs";
import type { ActiveStream, ChatStreamContextValue } from "./ChatStreamContext";
import type { ResumeController } from "./useResumeController";
import type { ToolActivityCall } from "../activity/agentActivity";
import { buildAssistantCommitPatch } from "./buildAssistantCommitPatch";
import { reorderCommittedReplyAfterSteer } from "../turns/steerReplyOrder";
import {
  recoverDroppedAgentReply,
  type DroppedAgentStream,
} from "./recoverDroppedAgentReply";
import { fetchRecoveredTurnMetadata } from "./recoverTurnUsage";
import { startPendingTurnRecovery } from "./startPendingTurnRecovery";
import { reconcileTerminalStreamTurns } from "./reconcileTerminalStreamTurns";
import { streamGateRefusal, upsertGateNotice } from "./gateNotice";
import { SELECTED_SESSION_UNAVAILABLE } from "./streamFailure";
import { recordProviderQuotaNotice } from "./providerQuotaNotice";
import { chatTrace } from "../chatDebug";

export interface UseChatStreamSyncArgs {
  selectedBot: string;
  selectedUser: string;
  /** Memoized streams for the selected bot only (agent bots may have several). */
  selectedBotStreams: ActiveStream[];
  chatStream: ChatStreamContextValue;
  /** Store-derived messages for the selected bot — mirrored into a ref here. */
  messages: Message[];
  loadRecentHistory: (showLoading?: boolean) => Promise<void>;
  // Pending-turn tracking (turns/usePendingAgentTurns).
  getPendingTurns: (botId: string) => Map<string, string>;
  bumpPendingTurns: () => void;
  isAgentBotRef: RefObject<boolean>;
  resumeController: ResumeController;
  // ChatUI-owned state setters.
  setIsStreaming: (value: boolean) => void;
  setIsLoading: (value: boolean) => void;
  setPendingActivityByMessageId: Dispatch<SetStateAction<Record<string, ToolActivityCall[]>>>;
  followBottom: (options?: { force?: boolean; settle?: boolean }) => void;
}

/** Every HTTP stream ended on its protocol terminal with a reply and without
 * an error or warning (a gate refusal arrives as one of those). A bare EOF
 * (proxy drop mid-turn) isn't clean: its turn may still be running. */
export function streamsFinishedCleanly(
  streams: ReadonlyArray<{ status: string; error?: string | null; warnings?: readonly string[]; content?: string | null; protocolComplete?: boolean }>,
): boolean {
  return streams.length > 0 && streams.every((stream) =>
    stream.status === "idle" && stream.protocolComplete === true && !!stream.content
    && !stream.error && !(stream.warnings?.length));
}

/** Turns still marked active that these streams may have started: mapped to
 * one of their user messages, or unmapped (turn_start seen, no trigger yet). */
export function streamTurnsStillActive(botId: string, userMessageIds: ReadonlySet<string>): string[] {
  const store = useChatStore.getState();
  const mapping = store.getBotState(botId).turnToMessageId;
  return (store.activeTurnsByBot[botId] ?? []).filter((turnId) => {
    const messageId = mapping[turnId];
    return messageId == null || userMessageIds.has(messageId);
  });
}

/** Every one of these user messages has a turn whose turn_complete arrived:
 * positive evidence the streams' turns finished, not just an empty active set
 * (turn_start can be missed, leaving nothing tracked). */
export function streamTurnsCompleted(botId: string, userMessageIds: ReadonlySet<string>): boolean {
  const store = useChatStore.getState();
  const mapping = store.getBotState(botId).turnToMessageId;
  const completed = new Set<string>();
  for (const [turnId, messageId] of Object.entries(mapping)) {
    if (userMessageIds.has(messageId) && store.turnCompletions[`${botId}:${turnId}`]) completed.add(messageId);
  }
  return userMessageIds.size > 0 && [...userMessageIds].every((id) => completed.has(id));
}

const streamTurnsSettled = (botId: string, userMessageIds: ReadonlySet<string>) =>
  streamTurnsStillActive(botId, userMessageIds).length === 0 && streamTurnsCompleted(botId, userMessageIds);

/** How long a cleanly finished stream waits for its turn_complete on the app
 * stream before reading the terminal row instead. */
export const TURN_COMPLETE_GRACE_MS = 4000;

/** TASK-3179: resolve true once turn_complete has arrived for every one of
 * these streams' turns and none is still active (the normal case, no
 * request), false after the grace
 * period: a terminal publication can expire, so the caller then reads the
 * terminal row and reconciles from it. */
export function awaitStreamTurnsComplete(
  botId: string, userMessageIds: ReadonlySet<string>, graceMs = TURN_COMPLETE_GRACE_MS,
): Promise<boolean> {
  if (streamTurnsSettled(botId, userMessageIds)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    const finish = (value: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(value);
    };
    const unsubscribe = useChatStore.subscribe(() => {
      if (streamTurnsSettled(botId, userMessageIds)) finish(true);
    });
    const timer = setTimeout(() => finish(false), graceMs);
  });
}

/**
 * Fetch the turn logs for the post-stream resume check. When the fetch fails
 * or returns non-OK, nothing can show a turn is still running, so run the
 * no-pending cleanup instead of leaving the spinner on and the error hidden.
 */
export async function fetchResumeTurnsOrSettle(
  fetchTurns: () => Promise<Response | null | undefined>,
  settle: () => Promise<void> | void,
): Promise<Response | null> {
  let res: Response | null | undefined;
  try {
    res = await fetchTurns();
  } catch {
    res = null;
  }
  if (res?.ok) return res;
  await settle();
  return null;
}

export function useChatStreamSync({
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
}: UseChatStreamSyncArgs): void {
  const messagesRef = useRef<Message[]>(messages);
  useEffect(() => { messagesRef.current = messages; }, [messages]);

  useEffect(() => {
    const onQueued = (event: Event) => {
      const detail = (event as CustomEvent<{ botId: string; userMessageId: string }>).detail;
      if (detail?.botId !== selectedBot) return;
      // An HTTP queued receipt is not a live local turn. Keep the spinner
      // only if another transport or a server-confirmed turn owns this bot.
      setIsLoading(false);
      const otherLocal = chatStream.getStreamsForBot(selectedBot).some(
        (stream) => stream.status === "streaming" && stream.userMessageId !== detail.userMessageId,
      );
      const serverActive = (useChatStore.getState().activeTurnsByBot[selectedBot] ?? []).length > 0;
      setIsStreaming(otherLocal || serverActive);
    };
    window.addEventListener("app:chat-queued", onQueued);
    return () => window.removeEventListener("app:chat-queued", onQueued);
  }, [selectedBot, chatStream, setIsLoading, setIsStreaming]);

  // ---- Sync local state from the persistent ChatStreamContext ----
  // When ChatUI mounts (or the context's activeStream changes), project the
  // context's accumulated stream data into the local messages / activity state
  // so rendering works identically to the old inline approach.
  // Agent bots may have multiple concurrent streams — we iterate all of them.
  const prevStreamKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const botStreams = selectedBotStreams;

    // No active streams for this bot — nothing to sync
    if (botStreams.length === 0) {
      if (prevStreamKeysRef.current.size > 0) {
        prevStreamKeysRef.current = new Set();
      }
      return;
    }

    const currentKeys = new Set<string>();
    let anyActive = false;
    let anyAdmitting = false;
    let anyTerminal = false;
    let latestActiveUserMsgId: string | null = null;
    let anyHasContent = false;
    // An agent stream that errored (e.g. proxy 502) whose error we deferred —
    // the completion path decides whether to surface it (turn truly gone) or
    // swallow it (turn still running → reconnect). See the error block below.
    let agentStreamDropped: DroppedAgentStream | null = null;

    // Project all streams' messages and activity into the store
    for (const stream of botStreams) {
      const streamKey = `${stream.userMessageId}:${stream.assistantMessageId}`;
      currentKeys.add(streamKey);
      const isNew = !prevStreamKeysRef.current.has(streamKey);
      const isActive = stream.status === "streaming";
      const isTerminal = stream.status === "idle" || stream.status === "error";

      if (isActive) anyActive = true;
      if (stream.status === "admitting") anyAdmitting = true;
      if (isTerminal) anyTerminal = true;
      if (isActive || stream.content) anyHasContent = true;

      // Project stream messages into the store for this bot.
      //
      // (TASK-flash-fix Phase 3+4) The two upserts in this block used to
      // fire EVERY rAF flush during streaming because this whole effect re-
      // runs when `selectedBotStreams` changes (which happens per token).
      // upsertMessage allocates new arrays + new entry objects regardless
      // of whether content actually changed, so every selector watching
      // `bots[selectedBot]` saw a new reference per frame → ChatUI re-
      // rendered → MessageList re-rendered → virtualizer recomputed
      // positions → flash. Worse, committing the assistant message during
      // streaming forced a brief dual-bubble window: InFlightBubble sat
      // alongside an empty committed MessageItem until handoff. Both now use
      // the same RichMarkdown renderer, but duplicate shells still flash and
      // disturb virtualized geometry.
      //
      // New shape:
      //   - User upsert: ONLY on `isNew`. The user-message id/content/
      //     timestamp don't change after startStream is called. Attachment
      //     patches are applied by handleSend's upload step
      //     directly. (External callers like BotDispatchPanel,
      //     useProjectChat, AvatarViewer, etc. don't pre-insert the user
      //     message into the store — the `isNew` upsert covers them.)
      //   - Assistant upsert: ONLY on terminal status (idle/error). During
      //     streaming, InFlightBubble owns the rendering, reading content
      //     straight from ChatStream context. When the stream ends, we
      //     commit the final content once; the parent flips to the
      //     committed MessageItem and InFlightBubble's 400ms grace bridges
      //     the swap so there's no blank frame.
      //
      // upsertMessage uses an object-spread merge, so any key included
      // here with `undefined` will CLOBBER the existing value on the
      // stored message.  That bit us: a text-only stream (no attachments
      // on stream.userMessage) was wiping `attachments` off the
      // already-upserted optimistic message between handleSend's
      // post-upload patch and the turn_complete history reload — image
      // would flash and vanish until refresh.  Build the patch
      // conditionally so we only touch attachment-related fields when we
      // actually have new values for them.
      if (isNew) {
        const userPatch: Message = {
          id: stream.userMessage.id,
          role: stream.userMessage.role,
          content: stream.userMessage.content,
          author: stream.userMessage.author,
          timestamp: stream.userMessage.timestamp,
        };
        if (stream.userMessage.attachments && stream.userMessage.attachments.length > 0) {
          userPatch.attachments = stream.userMessage.attachments;
          // Drop the base64 dataURLs once attachments[] is present — the
          // bubble render prefers attachments[] and base64 can be many MB.
          userPatch.imageDataUrls = undefined;
        } else if (stream.userMessage.imageDataUrls && stream.userMessage.imageDataUrls.length > 0) {
          userPatch.imageDataUrls = stream.userMessage.imageDataUrls;
        }
        useChatStore.getState().upsertMessage(selectedBot, userPatch);
      }

      // Commit the assistant message exactly once, at terminal status. The
      // stream's `content` field is the final accumulated text at this
      // point. During streaming InFlightBubble already showed this to the
      // user via useInFlightTurn — we just hand off rendering to the
      // committed MessageItem here so the message persists in the store
      // and picks up the full markdown + syntax-highlight pipeline.
      if (isTerminal && stream.content) {
        // Derive assistant timestamp from user message timestamp + 1ms
        // so the response always sorts immediately after its user message,
        // even when concurrent streams exist with interleaved creation times.
        // Use the STORE's current version of the user message timestamp
        // (which may have been updated to the server timestamp by history
        // reconciliation) rather than the stream's original local timestamp,
        // to avoid clock-skew issues where the local T+1ms ends up before
        // the server's user message timestamp.
        let assistantTs = stream.assistantMessage.timestamp;
        const botMessages = useChatStore.getState().getBotState(selectedBot).messages;
        // stream.userMessage.id is a canonical UUID from birth (EPIC TASK-217
        // / P1), identical to the id in the store, so a direct id lookup always
        // finds the rendered user row. The old content-fingerprint fallback
        // (for optimistic local-user-* ids replaced mid-stream) was removed in
        // P3 along with the rest of the reconciliation layer.
        const storeUserMsg = botMessages.find((m) => m.id === stream.userMessage.id);
        const userTsSource = storeUserMsg?.timestamp ?? stream.userMessage.timestamp;
        if (userTsSource != null) {
          const userMs = typeof userTsSource === "number"
            ? (userTsSource > 10_000_000_000 ? userTsSource : userTsSource * 1000)
            : new Date(String(userTsSource)).getTime();
          if (Number.isFinite(userMs)) {
            assistantTs = new Date(userMs + 1).toISOString();
          }
        }
        // Carry forward token usage if a `turn_complete` SSE event already
        // recorded it for this turn. That event grafts usage onto the committed
        // assistant message (useUnifiedEventStream), but it can fire BEFORE this
        // terminal commit — at which point the assistant message doesn't exist
        // yet, so the graft no-ops and the context pill only appeared after a
        // page reload (DB backfill). Reverse-map turn → this stream's user
        // message via turnToMessageId and pull the recorded usage so the pill
        // renders live. (turnCompletions is keyed `${botId}:${turnId}`.)
        let committedTokenUsage: TokenUsage | undefined;
        // TASK-661: same carry-forward for the per-turn changed-file summary.
        let committedChangedFiles: ChangedFilesSummary | undefined;
        let committedAttachments: MessageAttachment[] | undefined;
        let matchedTurnId: string | null = null;
        const stateNow = useChatStore.getState();
        const turnMap = stateNow.getBotState(selectedBot).turnToMessageId;
        for (const tid in turnMap) {
          const uid = turnMap[tid];
          if (uid === storeUserMsg?.id || uid === stream.userMessage.id) {
            matchedTurnId = tid;
            const tc = stateNow.turnCompletions[`${selectedBot}:${tid}`];
            if (tc?.tokenUsage && !committedTokenUsage) committedTokenUsage = tc.tokenUsage;
            if (tc?.changedFiles && !committedChangedFiles) committedChangedFiles = tc.changedFiles;
            if (tc?.attachments?.length && !committedAttachments) committedAttachments = tc.attachments;
            if (committedTokenUsage && committedChangedFiles && committedAttachments) break;
          }
        }
        // animate=false on the patch — the bubble was already painted by
        // InFlightBubble during streaming, so MessageItem must NOT re-fire
        // animate-slide-in-left on the handoff (post-turn alteration fix).
        // See buildAssistantCommitPatch.ts for the full rationale.
        useChatStore.getState().upsertMessage(
          selectedBot,
          buildAssistantCommitPatch({
            id: stream.assistantMessage.id,
            content: stream.content,
            timestamp: assistantTs,
            replyToMessageId: stream.userMessageId,
            completedAt: matchedTurnId
              ? stateNow.turnCompletions[`${selectedBot}:${matchedTurnId}`]?.ts
              : undefined,
            reasoning: stream.reasoning,
            reasoningSegments: stream.reasoningSegments,
            tokenUsage: committedTokenUsage,
            changedFiles: committedChangedFiles,
            attachments: committedAttachments,
            author: stream.assistantMessage.author,
          }),
        );
        if (matchedTurnId && committedChangedFiles) {
          useChatStore.getState().clearLiveChangedFiles(selectedBot, matchedTurnId);
        }
        // TASK-2146: the patch above keeps the reply next to its prompt; an
        // unanchored steer that arrived during the turn belongs above it.
        if (matchedTurnId) reorderCommittedReplyAfterSteer(selectedBot, matchedTurnId);

        // The assistant text travels on this HTTP stream, but terminal metadata
        // normally arrives on the separate unified SSE connection. If that event
        // is missed during reconnect / page churn (or an HMR-pinned old store
        // rejected the new changed-files action), recover this exact turn from the
        // finalized turn log. Never overwrite metadata that arrived live.
        if (!committedTokenUsage || !committedChangedFiles || !matchedTurnId) {
          void fetchRecoveredTurnMetadata(
            selectedBot,
            stream.userId,
            matchedTurnId,
            stream.userMessage.id,
          )
            .then((recovered) => {
              if (!recovered) return;
              const latest = useChatStore.getState().getBotState(selectedBot).messages
                .find((message) => message.id === stream.assistantMessage.id);
              if (!latest) return;
              const needsUsage = !latest.tokenUsage && recovered.tokenUsage;
              const needsChangedFiles = !latest.changedFiles && recovered.changedFiles;
              const needsCompletedAt = !latest.completedAt && recovered.completedAt;
              if (!needsUsage && !needsChangedFiles && !needsCompletedAt) return;
              useChatStore.getState().upsertMessage(selectedBot, {
                ...latest,
                ...(needsUsage
                  ? {
                      tokenUsage: recovered.tokenUsage,
                      model: latest.model ?? recovered.model,
                    }
                  : {}),
                ...(needsChangedFiles ? { changedFiles: recovered.changedFiles } : {}),
                ...(needsCompletedAt ? { completedAt: recovered.completedAt } : {}),
              });
              if (matchedTurnId && needsChangedFiles) {
                useChatStore.getState().clearLiveChangedFiles(selectedBot, matchedTurnId);
              }
            })
            .catch(() => {
              // Best-effort durability net; the next history sync can still graft it.
            });
        }
      }

      // Sync pending tool activity from context. queueMicrotask wraps the
      // setState in a callback so react-hooks/set-state-in-effect doesn't fire.
      queueMicrotask(() => {
        setPendingActivityByMessageId((prev) => {
          const contextActivity = stream.pendingActivity[stream.userMessageId] || [];
          const localActivity = prev[stream.userMessageId] || [];
          if (contextActivity.length === localActivity.length && contextActivity === localActivity) return prev;
          return { ...prev, [stream.userMessageId]: contextActivity };
        });
      });

      if (isActive) {
        latestActiveUserMsgId = stream.userMessageId;
      }

      if (isNew && isActive) {
        // New stream — set up tracking
        if (!isAgentBotRef.current) {
          resumeController.setResumeTurnId(null);
        }
        useChatStore.getState().setLastStreamUserMsgId(selectedBot, stream.userMessageId);

        // Note: no longer call reKeyOrphanedActivity here. Late tool events
        // for prior turns now resolve via the preserved turnToMessageId
        // cache, so they no longer orphan to raw turn_id and don't need a
        // sweep. Sweeping was the actual cause of "tool calls pop up under
        // the new message" — it dumped every leftover orphan into whichever
        // message the user just sent.
      }

      // Handle per-stream errors. A freeze/hold refusal admitted no turn, so
      // it gets its plain notice now, even for agent bots (TASK-1233).
      const refusal = streamGateRefusal(stream);
      if (refusal) {
        upsertGateNotice(selectedBot, stream.userMessageId, refusal);
      } else if (stream.status === "error" && stream.error) {
        const unavailable = stream.error === SELECTED_SESSION_UNAVAILABLE;
        if (isAgentBotRef.current && !unavailable) {
          // Agent turns keep running server-side even when the HTTP stream
          // drops (e.g. a reverse-proxy 502 on a slow first byte). Don't paint
          // a hard error bubble here — the completion path below queries
          // turn-logs and, finding the turn still running, enters resume mode
          // and reconnects via the unified event stream + turn_complete. A
          // premature ❌ would sit next to the real response that arrives
          // moments later. If the turn is genuinely gone (no pending turn),
          // the completion path surfaces this deferred error instead.
          agentStreamDropped = {
            userMessageId: stream.userMessageId,
            assistantMessageId: stream.assistantMessageId,
            error: stream.error,
          };
          console.warn(
            "[ChatUI] Agent stream dropped (",
            stream.error,
            ") — deferring to resume/turn_complete instead of an error bubble",
          );
        } else {
          useChatStore.getState().upsertMessage(selectedBot, {
            id: `error-${stream.userMessageId}`,
            role: "assistant" as const,
            content: `❌ ${stream.error}`,
            ...(unavailable ? { localNotice: true } : {}),
            timestamp: new Date().toISOString(),
          });
          void recordProviderQuotaNotice(selectedBot, stream.error);
        }
      } else if (isTerminal && !stream.content && stream.warnings.length > 0) {
        // Upstream backend failures arrive as service.warning events
        // (stream_interrupted) followed by a clean finish_reason=stop, so
        // stream.status never becomes "error". Without this, a turn that
        // died before producing any content vanishes silently — the user
        // sends a message and "nothing happens". Surface the warning as an
        // error bubble so the failure is visible and retryable.
        useChatStore.getState().upsertMessage(selectedBot, {
          id: `error-${stream.userMessageId}`,
          role: "assistant" as const,
          content: `❌ ${stream.warnings.join("\n")}`,
          timestamp: new Date().toISOString(),
        });
        void recordProviderQuotaNotice(selectedBot, stream.warnings.join("\n"));
      }
    }

    prevStreamKeysRef.current = currentKeys;

    // Sync streaming flags based on aggregate state. queueMicrotask wraps the
    // setState calls in a callback to satisfy react-hooks/set-state-in-effect.
    if (anyActive) {
      queueMicrotask(() => {
        setIsStreaming(true);
        if (anyHasContent) {
          setIsLoading(false);
        }
      });
      if (latestActiveUserMsgId) {
        useChatStore.getState().setActiveStreamMessageId(selectedBot, latestActiveUserMsgId);
      }
    }
    // Handle completion: when ALL streams have finished (none active, at least one terminal)
    // OR when some streams finished while others are still running (clear only finished streams)
    if (anyTerminal) {
      if (!anyActive && !anyAdmitting) {
        // All HTTP streams done. Do not refresh history here: that can replace
        // optimistic message IDs before turn_complete reconciliation runs,
        // which makes streamed tool activity appear to vanish.
        void (async () => {
          chatStream.clearStream(selectedBot);

          try {
            const isAgent = isAgentBotRef.current;
            const turnLimit = isAgent ? "10" : "1";
            const turnParams = new URLSearchParams({ bot_id: selectedBot, limit: turnLimit });
            if (selectedUser) turnParams.set("user_id", selectedUser);
            // No pending turn is knowable, or none is running: drop the
            // spinner and surface any held-back stream error.
            const settleNoPending = async () => {
              const recoveredDroppedReply = agentStreamDropped
                ? await recoverDroppedAgentReply({
                    assistantMessageId: agentStreamDropped.assistantMessageId,
                    loadRecentHistory,
                    getMessages: () => useChatStore.getState().getBotState(selectedBot).messages,
                  })
                : false;
              useChatStore.getState().setActiveStreamMessageId(selectedBot, null);
              useChatStore.getState().setLastStreamUserMsgId(selectedBot, null);
              setIsStreaming(false);
              setIsLoading(false);
              // The HTTP stream errored AND no turn is still running, so an
              // agent turn we deferred above is genuinely gone (not a
              // recoverable proxy drop). Surface the error we held back so
              // the failure is visible instead of vanishing silently.
              if (agentStreamDropped && !recoveredDroppedReply) {
                useChatStore.getState().upsertMessage(selectedBot, {
                  id: `error-${agentStreamDropped.userMessageId}`,
                  role: "assistant" as const,
                  content: `❌ ${agentStreamDropped.error}`,
                  timestamp: new Date().toISOString(),
                });
                void recordProviderQuotaNotice(selectedBot, agentStreamDropped.error);
              }
              // No pending turns — flush stale pending activity.
              // For agent bots, skip: turn_complete merges activity properly.
              if (!isAgentBotRef.current) {
                setPendingActivityByMessageId({});
              }
            };
            // TASK-3179: a clean stream's turn ended, and its turn_complete on
            // the app stream carries the turn's metadata, so no turn-logs read.
            // Only when that event never clears the turn (a terminal
            // publication can expire) or the stream errored, warned or was cut
            // off does the terminal row decide.
            if (streamsFinishedCleanly(botStreams) && await awaitStreamTurnsComplete(
              selectedBot, new Set(botStreams.map((stream) => stream.userMessageId)),
            )) {
              await settleNoPending();
              return;
            }
            const turnRes = await fetchResumeTurnsOrSettle(
              () => fetchTurnLogsWithFallback(turnParams),
              settleNoPending,
            );
            if (turnRes) {
              const turnData = (await turnRes.json()) as {
                turns?: Array<{
                  id?: string; status?: string; ended_at?: string | null;
                  trigger_message_id?: string; assistant_message_id?: string;
                  session_id?: string | null; model?: string | null;
                  token_usage?: TokenUsage | null; changed_files?: ChangedFilesSummary | null;
                }>;
              };
              const streamUserMessageIds = new Set(botStreams.map((s) => s.userMessageId));
              reconcileTerminalStreamTurns(selectedBot, selectedUser,
                new Map(botStreams.map((stream) => [stream.userMessageId, stream.sessionId])),
                turnData.turns || []);
              const pendingTurns = (turnData.turns || []).filter(
                (t) => t.id &&
                  !useChatStore.getState().turnCompletions[`${selectedBot}:${t.id}`] &&
                  isPendingTurn(t) &&
                  (!isAgent || (t.trigger_message_id != null && streamUserMessageIds.has(t.trigger_message_id)))
              );

              if (pendingTurns.length > 0) {
                if (isAgent) {
                  const store = useChatStore.getState();
                  const { latestMessageId, reKeyMap } = startPendingTurnRecovery({
                    resumeController,
                    bot: selectedBot,
                    user: selectedUser || null,
                    pendingTurns,
                    botPending: getPendingTurns(selectedBot),
                    setTurnMessageMapping: store.setTurnMessageMapping,
                    bumpPendingTurns,
                  });
                  if (latestMessageId) {
                    store.setLastStreamUserMsgId(selectedBot, latestMessageId);
                  }
                  if (Object.keys(reKeyMap).length > 0) {
                    store.reKeyActivityByMapping(selectedBot, reKeyMap);
                  }
                  if (latestMessageId) {
                    const knownIds = new Set(messagesRef.current.map((m) => m.id));
                    store.reKeyOrphanedActivity(selectedBot, knownIds, latestMessageId);
                  }
                } else {
                  const lastTurn = pendingTurns[0];
                  const lastUserMsg = [...messagesRef.current]
                    .reverse()
                    .find((m) => m.role === "user");
                  if (lastUserMsg?.id && lastTurn.id) {
                    chatTrace("[ChatUI] Turn still running, entering resume mode:", lastTurn.id);
                    resumeController.setResumeTurnId(lastTurn.id);
                    useChatStore.getState().setLastStreamUserMsgId(selectedBot, lastUserMsg.id);
                    useChatStore.getState().setActiveStreamMessageId(selectedBot, lastUserMsg.id);
                  }
                }
                setIsStreaming(true);
                const anyStreamHasContent = botStreams.some((s) => s.content);
                if (!anyStreamHasContent) {
                  setIsLoading(true);
                }
              } else {
                await settleNoPending();
              }
            }
          } catch {
            // ignore resume check errors
          }
        })();

        requestAnimationFrame(() => {
          followBottom({ settle: true });
        });
      } else {
        // Some streams finished, others still running — do nothing.
        // Completed streams will be cleared when ALL streams finish
        // (prevents orphaned messages and ordering issues from partial cleanup).
      }
    }
  }, [selectedBotStreams, selectedBot, selectedUser, loadRecentHistory, chatStream, followBottom, bumpPendingTurns, getPendingTurns, isAgentBotRef, resumeController, setIsStreaming, setIsLoading, setPendingActivityByMessageId]);
}
