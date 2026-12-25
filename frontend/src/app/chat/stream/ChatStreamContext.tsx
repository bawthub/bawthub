"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { viewerTimeZone } from "@/lib/viewerTimeZone";
import { upsertStreamingToolCall } from "../activity/agentActivity";
import type { ReasoningSegment } from "../interleave";
import { chatDebug } from "../chatDebug";
import { useChatStore } from "../useChatStore";
import type { MessageAuthor } from "../messageAuthor";
import type { ActiveStream, ChatRequestMessage, ChatStreamContextValue, StreamMessage } from "./streamTypes";
export type { ActiveStream, ChatRequestMessage, ChatStreamContextValue, StreamMessage, StreamStatus } from "./streamTypes";
import { ChatStreamActionsContext, useStableChatStreamActions } from "./chatStreamActions";
export { useChatStreamActions, type ChatStreamActions } from "./chatStreamActions";
import { useActiveTurnsReconcile } from "../useActiveTurnsReconcile";
import { makeMessageId } from "../makeMessageId";
import { buildAssistantCommitPatch } from "./buildAssistantCommitPatch";
import { findTurnReply, replyText } from "../turns/settleTurn";
import { describeStreamFailure, inStreamRefusal, responseFailure } from "./streamFailure";
import { REASONING_IDLE_MS } from "../reasoning/activeReasoning";
import { publishLiveTurnUsage } from "../usage/liveTurnUsage";
import { parseTurnUsageEvent } from "../usage/turnUsageEvent";
import { orphanedStreamKeys } from "./orphanedStreams";
import { retireTerminalStreams } from "./terminalStreamCleanup";
import { closeStreamDelivery, markStreamDelivered, openStreamDelivery } from "./deliveredStreams";
import { parseOrdinaryQueueReceipt, releaseQueuedRequestPointers } from "./ordinaryQueueReceipt";
import { notifyOrdinaryQueueReceipt } from "./notifyOrdinaryQueueReceipt";
import { settleOnce, UNCONFIRMED_DELIVERY, type DeliveryOutcome, type DeliverySettler } from "./deliveryOutcome";
import type { TurnCompleteEvent, TurnStartEvent } from "../unifiedEventTypes";
import { isAskUserQuestionCall } from "../toolIdentity";
import { handleSessionResumed } from "../threads/sessionResumptionEvents";
import { useVoiceCall } from "../../VoiceCallContext";
import { useAvatarAnimations } from "../../avatar/useAnimationCatalog";
import { useMirrorRef } from "../useMirrorRef";
import { noteSentMessage } from "../voice/speakerClaims";
import { useSideChats, type ChatLane } from "../sideChat/sideChatStore";

/**
 * Commit a stream's accumulated partial content to the store before the stream
 * is removed on Stop/cancel. Hitting Stop should FREEZE the visible partial —
 * the in-flight bubble unmounts the instant the stream is deleted, so without
 * this the streamed-so-far text vanishes and the user is left with only their
 * own prompt. `stream.content` is the exact field the in-flight bubble renders,
 * so this captures precisely what is on screen. `animate: false` makes the
 * handoff to the committed MessageItem seamless (same as the terminal commit).
 */
function commitPartialOnCancel(stream: ActiveStream): void {
  if (!stream.content && !stream.reasoning) return;
  const { messages } = useChatStore.getState().getBotState(stream.botId);
  const existing = findTurnReply(messages, { assistantId: stream.assistantMessageId });
  useChatStore.getState().upsertMessage(
    stream.botId,
    buildAssistantCommitPatch({
      id: stream.assistantMessageId,
      content: replyText({ committed: stream.content, partial: existing?.content }),
      timestamp: stream.assistantMessage.timestamp,
      replyToMessageId: stream.userMessageId,
      reasoning: stream.reasoning,
      reasoningSegments: stream.reasoningSegments,
      author: stream.assistantMessage.author,
    }),
  );
}

// ---- Context ---------------------------------------------------------------

const ChatStreamContext = createContext<ChatStreamContextValue | null>(null);

/** Stable "who is streaming right now" view.
 *
 *  Lives in a SEPARATE context so consumers that only care about the set of
 *  currently-streaming bots (e.g. FloatingBotList in the global nav) don't
 *  re-render on every flushed token — which would otherwise be ~60 Hz on
 *  every page including ones with no chat UI. The Set identity here only
 *  changes when a bot enters or leaves "streaming" status. */
interface ChatStreamSummary {
  streamingBotIds: Set<string>;
}
const ChatStreamSummaryContext = createContext<ChatStreamSummary | null>(null);

const STREAM_PAUSE_NEWLINE_MS = 800;

export function useChatStream(): ChatStreamContextValue {
  const ctx = useContext(ChatStreamContext);
  if (!ctx) throw new Error("useChatStream must be used within ChatStreamProvider");
  return ctx;
}

export function useChatStreamSummary(): ChatStreamSummary {
  const ctx = useContext(ChatStreamSummaryContext);
  if (!ctx) throw new Error("useChatStreamSummary must be used within ChatStreamProvider");
  return ctx;
}

// ---- Provider --------------------------------------------------------------

export function ChatStreamProvider({ children }: { children: React.ReactNode }) {
  const [streams, setStreams] = useState<Record<string, ActiveStream>>({});
  const { isAvatarVisible } = useVoiceCall();
  const avatarAnimations = useAvatarAnimations(isAvatarVisible);
  const avatarVisibleRef = useMirrorRef(avatarAnimations.visible);
  const animationCatalogRef = useMirrorRef(avatarAnimations.animations);
  // Per-stream abort controllers and stream refs (keyed by stream key)
  const abortRefs = useRef<Record<string, AbortController>>({});
  const streamRefs = useRef<Record<string, ActiveStream>>({});
  /** Per-stream `onDelivery` settlers (only for callers that asked). */
  const deliveryRefs = useRef<Record<string, DeliverySettler>>({});
  const flushRefs = useRef<Record<string, () => void>>({});

  const retireOrphanedStreams = useCallback((serverActive: ReadonlySet<string>, requestedAt: number) => {
    const orphaned = orphanedStreamKeys(streamRefs.current, serverActive, requestedAt);
    for (const key of orphaned) {
      const stream = streamRefs.current[key];
      flushRefs.current[key]?.();
      commitPartialOnCancel(streamRefs.current[key] ?? stream);
      abortRefs.current[key]?.abort();
      delete abortRefs.current[key];
      delete flushRefs.current[key];
      delete streamRefs.current[key];
    }
    if (orphaned.length) setStreams((prev) => {
      const next = { ...prev };
      for (const key of orphaned) delete next[key];
      return next;
    });
  }, []);
  useActiveTurnsReconcile({ onServerActiveBots: retireOrphanedStreams });

  // A finished turn also ends the local streams that carried it.
  useEffect(() => {
    const onTurnComplete = (e: Event) => {
      const detail = (e as CustomEvent<TurnCompleteEvent>).detail;
      if (!detail?.bot_id || !detail.turn_id) return;
      const retired = retireTerminalStreams(detail, streamRefs.current, abortRefs.current, flushRefs.current);
      if (retired.length) setStreams((prev) => {
        const next = { ...prev };
        for (const key of retired) if (!streamRefs.current[key]) delete next[key];
        return next;
      });
    };
    window.addEventListener("app:turn-complete", onTurnComplete);
    return () => window.removeEventListener("app:turn-complete", onTurnComplete);
  }, []);

  const updateStream = useCallback((streamKey: string, updater: (prev: ActiveStream) => ActiveStream) => {
    const current = streamRefs.current[streamKey];
    if (!current) return;
    const next = updater(current);
    streamRefs.current[streamKey] = next;
    setStreams((prev) => streamRefs.current[streamKey] === next
      ? { ...prev, [streamKey]: next } : prev);
  }, []);

  const promoteAdmittedStream = useCallback((key: string, botId: string, userMessageId: string) => {
    const current = streamRefs.current[key];
    if (!current || current.botId !== botId || current.userMessageId !== userMessageId ||
        current.status !== "admitting") return;
    deliveryRefs.current[key]?.({ ok: true, kind: "admitted" });
    updateStream(key, (stream) => ({ ...stream, status: "streaming" }));
    useChatStore.getState().setLastStreamUserMsgId(botId, userMessageId);
    useChatStore.getState().setActiveStreamMessageId(botId, userMessageId);
  }, [updateStream]);

  useEffect(() => {
    const onAnnounced = (event: Event) => {
      const turn = (event as CustomEvent<TurnStartEvent>).detail;
      if (!turn?.bot_id || !turn.trigger_message_id) return;
      const stream = streamRefs.current[turn.trigger_message_id];
      if (stream && (!turn.assistant_message_id || stream.assistantMessageId === turn.assistant_message_id)) {
        promoteAdmittedStream(turn.trigger_message_id, turn.bot_id, turn.trigger_message_id);
      }
    };
    window.addEventListener("app:turn-announced", onAnnounced);
    return () => window.removeEventListener("app:turn-announced", onAnnounced);
  }, [promoteAdmittedStream]);

  const getStreamsForBot = useCallback((botId: string): ActiveStream[] => {
    return Object.values(streams).filter((s) => s.botId === botId);
  }, [streams]);

  const startStream = useCallback(
    ({
      botId,
      userId,
      userMessage,
      assistantAuthor,
      injectUserPrefix = false,
      ttsMode = false,
      requestMessages,
      forwardFullMessageList = false,
      augmentMemory = true,
      isAgentBot,
      parentTurnId,
      answeredQuestionId,
      taskId,
      sessionId,
      lane = "main",
      sendPastFreeze = false,
      afterTurn = false,
      onDelivery,
      onStreamEnd,
      onRefused,
    }: {
      botId: string;
      userId: string;
      userMessage: StreamMessage;
      /** Executing bot author for the assistant row. */
      assistantAuthor?: MessageAuthor;
      injectUserPrefix?: boolean;
      ttsMode?: boolean;
      requestMessages?: ChatRequestMessage[];
      forwardFullMessageList?: boolean;
      augmentMemory?: boolean;
      isAgentBot: boolean;
      // TASK-269: continuation turn answering a deferred AskUserQuestion.
      parentTurnId?: string;
      answeredQuestionId?: string;
      /** EPIC TASK-217 / P3: explicit task association for the task-row
       *  live-response binding (replaces the `local-task-user-${taskId}-*`
       *  id-prefix match). */
      taskId?: string;
      /** TASK-254: selected-thread turn (explicit session_id path). */
      sessionId?: string | null;
      /** TASK-3888: "side" sends to the open side chat in `sessionId`. */
      lane?: ChatLane;
      sendPastFreeze?: boolean;
      /** TASK-3514: "Send after this turn" — llm-bawt must not steer it into a running turn. */
      afterTurn?: boolean;
      onDelivery?: DeliverySettler;
      onStreamEnd?: DeliverySettler;
      /** TASK-3888: refused inside an accepted stream; nothing was saved or run. */
      onRefused?: (error: Error) => void;
    }) => {
      // Agent bots support concurrent streams — use userMessageId as key
      // so each message gets its own independent stream slot.
      // Non-agent bots use botId (one stream per bot, abort previous).
      const streamKey = isAgentBot ? userMessage.id : botId;
      // TASK-3276: the reply to this message is read aloud on this device.
      noteSentMessage(botId, userMessage.id);

      if (!isAgentBot) {
        // Cancel any existing stream FOR THIS BOT ONLY (non-agent bots)
        const existingAbort = abortRefs.current[botId];
        if (existingAbort) {
          existingAbort.abort();
          delete abortRefs.current[botId];
        }
      }

      const assistantMessageId = makeMessageId();
      if (lane === "side") useSideChats.getState().recordLane(null, [userMessage.id, assistantMessageId]);
      const assistantMessage: StreamMessage = {
        id: assistantMessageId,
        role: "assistant",
        content: "",
        timestamp: new Date().toISOString(),
        ...(assistantAuthor ? { author: assistantAuthor } : {}),
      };

      const initial: ActiveStream = {
        botId,
        userId,
        userMessageId: userMessage.id,
        assistantMessageId,
        taskId,
        sessionId,
        status: isAgentBot ? "admitting" : "streaming",
        content: "",
        reasoning: "",
        reasoningUpdatedAt: null,
        reasoningBreakOffsets: [],
        reasoningSegments: [],
        userMessage,
        assistantMessage,
        pendingActivity: { [userMessage.id]: [] },
        warnings: [],
        startedAt: Date.now(),
      };

      streamRefs.current[streamKey] = initial;
      setStreams((prev) => ({ ...prev, [streamKey]: initial }));

      // Prime global per-bot stream routing before the HTTP request starts.
      // Tool events can arrive over the app-level SSE connection before
      // ChatUI's projection effect runs; without this, early tool_start
      // events are keyed under raw turn_id and never render under the user
      // message.  This is a synchronous store write, not an extra fetch.
      if (!isAgentBot) {
        useChatStore.getState().setLastStreamUserMsgId(botId, userMessage.id);
        useChatStore.getState().setActiveStreamMessageId(botId, userMessage.id);
      }

      const controller = new AbortController();
      abortRefs.current[streamKey] = controller;
      const isCurrent = () => abortRefs.current[streamKey] === controller && !controller.signal.aborted;
      const updateCurrentStream = (updater: (prev: ActiveStream) => ActiveStream) => {
        if (isCurrent()) updateStream(streamKey, updater);
      };
      // Exactly one authoritative outcome for callers that must report "sent".
      const settle: DeliverySettler = settleOnce((outcome) => {
        if (deliveryRefs.current[streamKey] === settle) delete deliveryRefs.current[streamKey];
        onDelivery?.(outcome);
      });
      if (onDelivery) deliveryRefs.current[streamKey] = settle;
      // TASK-2767: turn end may wait on this stream's outcome; every end closes it.
      openStreamDelivery(botId, assistantMessageId);
      const finish = settleOnce((outcome: DeliveryOutcome) => {
        closeStreamDelivery(botId, assistantMessageId);
        onStreamEnd?.(outcome);
      });

      return (async () => { try {
        // Build request message list. Normal chat sends only the latest user
        // message; advanced callers can prepend system context and ask the
        // shared /api/chat route to forward the full list.
        //
        // Image attachments used to be inlined here as `image_url` content
        // parts carrying multi-MB base64 dataURLs.  Post-TASK-228 they're
        // referenced by asset_id (uploaded out-of-band via
        // /api/chat/uploads) and shipped as `attachment_ids` ON the user
        // message itself — matches the llm-bawt ChatMessage schema (TASK-225)
        // which resolves the ids server-side at the LLM-call boundary.
        const attachmentIds = userMessage.attachmentIds && userMessage.attachmentIds.length > 0
          ? userMessage.attachmentIds
          : undefined;

        const messagesToSend = requestMessages && requestMessages.length > 0
          ? requestMessages
          : [{
              role: userMessage.role,
              // TASK-3360: a private bot's attachments ride the message itself.
              content: userMessage.inlineParts?.length
                ? [{ type: "text", text: userMessage.content }, ...userMessage.inlineParts]
                : userMessage.content,
              ...(attachmentIds ? { attachment_ids: attachmentIds } : {}),
            }];

        chatDebug("req", streamKey, {
          botId,
          userId,
          msgs: messagesToSend.length,
          augmentMemory,
          forwardFullMessageList,
          attachments: attachmentIds?.length ?? 0,
        });

        const response = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: messagesToSend,
            botId,
            user: userId,
            // llm-bawt keeps it as this user's zone: reminders and bots go by it.
            time_zone: viewerTimeZone(),
            inject_user_prefix: injectUserPrefix,
            // True when "Speak responses" is on for this bot (TASK-2428), for
            // every bot. llm-bawt then asks for speak-friendly prose; for
            // agents it stamps chat.agent_voice_prefix and uses request
            // tts_mode alone (no bot.tts_mode double-dose).
            // Real voice turns still reach agents via the voice backend's
            // session.update, not this path.
            tts_mode: ttsMode,
            avatar_visible: avatarVisibleRef.current,
            ...(avatarVisibleRef.current && animationCatalogRef.current.length > 0
              ? { animations: animationCatalogRef.current }
              : {}),
            augment_memory: augmentMemory,
            forward_full_message_list: forwardFullMessageList,
            // Frontend-generated user message UUID — persisted as
            // turn_log.trigger_message_id so /v1/tool-calls can be joined
            // back to history messages on resume after a hard refresh.
            user_message_id: userMessage.id,
            // Frontend-minted ASSISTANT row UUID — the SAME id this live bubble
            // renders under. The backend persists the assistant history row under
            // it, so the reload returns a matching id and upsert-merges into one
            // bubble instead of two (closes the EPIC TASK-217 assistant-identity
            // gap; kills the double-bubble-until-refresh symptom).
            assistant_message_id: assistantMessageId,
            // TASK-269: link a continuation turn back to the question it answers.
            ...(parentTurnId ? { parent_turn_id: parentTurnId } : {}),
            ...(answeredQuestionId ? { answered_question_id: answeredQuestionId } : {}),
            // TASK-254: selected-thread turn — llm-bawt validates ownership
            // and scopes persistence + context to this session (TASK-251).
            ...(sessionId ? { session_id: sessionId } : {}),
            // TASK-3888: llm-bawt refuses this if the side is no longer open.
            ...(lane === "side" ? { lane } : {}),
            // TASK-2853: Send anyway on a freeze refusal (this one message).
            ...(sendPastFreeze ? { send_past_freeze: true } : {}),
            ...(afterTurn ? { after_turn: true } : {}),
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          chatDebug("err", streamKey, { status: response.status, statusText: response.statusText });
          throw await responseFailure(response);
        }

        chatDebug("res", streamKey, { status: response.status, contentType: response.headers.get("content-type") });

        const reader = response.body?.getReader();
        if (!reader) throw new Error("No response body");

        // Continue streaming in the background after the request has been accepted.
        void (async () => {
          // rAF-aligned content flush. Tokens used to call setStreams() directly,
          // which on fast models (50-100 tok/s) meant 50-100 React reconciles per
          // second across every consumer of ChatStreamContext — including
          // FloatingBotList in the global nav, which re-rendered on every token
          // on every page. We coalesce intra-frame tokens into one update.
          let pendingContentSnapshot: string | null = null;
          // Reasoning ("thinking") coalesces on the SAME rAF as content so the
          // lane streams smoothly without its own render storm (TASK-301).
          let pendingReasoningSnapshot: string | null = null;
          let pendingReasoningUpdatedAt: number | null = null;
          let pendingReasoningBreakOffsetsSnapshot: number[] | null = null;
          // Offset-stamped reasoning runs (see ActiveStream.reasoningSegments).
          // A fresh array of fresh objects is snapshotted on flush so React's
          // referential equality sees the change (segments are mutated in place
          // in `accumulatedReasoningSegments` below).
          let pendingReasoningSegmentsSnapshot: ReasoningSegment[] | null = null;
          let flushScheduled = false;

          const flushPendingContent = () => {
            if (
              pendingContentSnapshot === null &&
              pendingReasoningSnapshot === null &&
              pendingReasoningBreakOffsetsSnapshot === null &&
              pendingReasoningSegmentsSnapshot === null
            )
              return;
            const snapshot = pendingContentSnapshot;
            const reasoningSnapshot = pendingReasoningSnapshot;
            const reasoningUpdatedAt = pendingReasoningUpdatedAt;
            const reasoningBreakOffsetsSnapshot = pendingReasoningBreakOffsetsSnapshot;
            const reasoningSegmentsSnapshot = pendingReasoningSegmentsSnapshot;
            pendingContentSnapshot = null;
            pendingReasoningSnapshot = null;
            pendingReasoningUpdatedAt = null;
            pendingReasoningBreakOffsetsSnapshot = null;
            pendingReasoningSegmentsSnapshot = null;
            updateCurrentStream((prev) => ({
              ...prev,
              ...(snapshot !== null
                ? {
                    content: snapshot,
                    assistantMessage: { ...prev.assistantMessage, content: snapshot },
                  }
                : {}),
              ...(reasoningSnapshot !== null
                ? {
                    reasoning: reasoningSnapshot,
                    reasoningUpdatedAt: reasoningUpdatedAt ?? Date.now(),
                  }
                : {}),
              ...(reasoningBreakOffsetsSnapshot !== null
                ? { reasoningBreakOffsets: reasoningBreakOffsetsSnapshot }
                : {}),
              ...(reasoningSegmentsSnapshot !== null
                ? { reasoningSegments: reasoningSegmentsSnapshot }
                : {}),
            }));
          };

          if (!isCurrent()) { await reader.cancel().catch(() => {}); return; }
          flushRefs.current[streamKey] = flushPendingContent;
          const scheduleContentFlush = () => {
            if (flushScheduled) return;
            flushScheduled = true;
            requestAnimationFrame(() => {
              flushScheduled = false;
              flushPendingContent();
            });
          };

          try {
            const decoder = new TextDecoder();
            let accumulatedContent = "";
            // Client-only plain-chat breaks; a server text_offset excludes them.
            let clientBreakChars = 0;
            let accumulatedReasoning = "";
            const accumulatedReasoningBreakOffsets: number[] = [];
            let lastReasoningAt = 0;
            // Mutable source for reasoningSegments; snapshotted (deep-copied) on
            // each flush. The trailing segment grows in place while the model
            // keeps thinking at the same content offset; a new segment opens once
            // content advances and fresh reasoning arrives.
            const accumulatedReasoningSegments: ReasoningSegment[] = [];
            // TASK-3102: tool calls started so far (stamps each reasoning run).
            const seenToolIds = new Set<string>();
            let toolsSeen = 0;
            let lineBuffer = "";
            let lastContentAt = 0;
            let needsThoughtBreak = false;
            // TASK-2767: only a protocol terminal ([DONE] or a final
            // finish_reason) proves the reply arrived whole; a bare EOF doesn't.
            let sawProtocolTerminal = false;
            // A chunk that couldn't be read or applied: the reply here has a gap.
            let lostChunk = false;
            let chunkCount = 0;
            let totalBytes = 0;
            let lastChunkLogAt = 0;

            while (true) {
              const { done, value } = await reader.read();
              if (!isCurrent()) { await reader.cancel().catch(() => {}); return; }
              if (done) break;

              const chunk = decoder.decode(value, { stream: true });
              chunkCount++;
              totalBytes += value.byteLength;
              // Throttle chunk logs to max 1/sec to avoid console flood
              const chunkNow = Date.now();
              if (chunkNow - lastChunkLogAt >= 1000) {
                chatDebug("chunk", streamKey, { n: chunkCount, bytes: totalBytes });
                lastChunkLogAt = chunkNow;
              }
              lineBuffer += chunk;
              const parts = lineBuffer.split("\n");
              lineBuffer = parts.pop() || "";

              for (const line of parts) {
                const trimmed = line.trim();
                if (trimmed === "" || trimmed.startsWith(":")) continue;
                if (!trimmed.startsWith("data: ")) continue;

                const data = trimmed.slice(6);
                if (data === "[DONE]") { sawProtocolTerminal = true; continue; }

                let parsed;
                try {
                  parsed = JSON.parse(data);
                } catch (error) {
                  lostChunk = true;
                  console.error("[ChatStreamContext] Unreadable stream chunk", { userMessageId: userMessage.id }, error);
                  continue;
                }

                try {
                  if (parsed?.object === "chat.completion.queued" ||
                      parsed?.object === "chat.completion.in_flight") {
                    try {
                      const receipt = parseOrdinaryQueueReceipt(parsed);
                      if (!receipt || receipt.user_message_id !== userMessage.id ||
                          receipt.assistant_message_id !== assistantMessageId) {
                        throw new Error("Ordinary turn acknowledgement identity mismatch");
                      }
                      releaseQueuedRequestPointers(botId, receipt);
                      notifyOrdinaryQueueReceipt(botId, receipt);
                      // No model response belongs to this HTTP request. The
                      // durable fallback will announce its own turn_start and
                      // turn_complete on unified SSE under the original IDs.
                      delete abortRefs.current[streamKey];
                      delete streamRefs.current[streamKey];
                      delete flushRefs.current[streamKey];
                      setStreams((prev) => {
                        const next = { ...prev };
                        delete next[streamKey];
                        return next;
                      });
                      window.dispatchEvent(new CustomEvent("app:chat-queued", {
                        detail: { botId, userMessageId: userMessage.id, deliveryId: receipt.delivery_id ?? null },
                      }));
                      settle({ ok: true, kind: "queued" });
                      finish({ ok: true, kind: "queued" });
                      await reader.cancel().catch(() => {});
                      return;
                    } catch (error) {
                      settle({ ok: false, error: error instanceof Error ? error.message : String(error) });
                      finish({ ok: false, error: error instanceof Error ? error.message : String(error) });
                      updateCurrentStream((prev) => ({
                        ...prev, status: "error",
                        error: error instanceof Error ? error.message : String(error),
                      }));
                      await reader.cancel().catch(() => {});
                      return;
                    }
                  }

                  const refused = parsed?.object === "service.warning" && !accumulatedContent && Array.isArray(parsed.warnings)
                    ? inStreamRefusal(parsed.warnings.map(String), lane === "side") : null;
                  if (refused) {
                    settle({ ok: false, error: refused.message });
                    finish({ ok: false, error: refused.message });
                    updateCurrentStream((prev) => ({ ...prev, status: "error", error: refused.message }));
                    onRefused?.(refused);
                    await reader.cancel().catch(() => {});
                    return;
                  }

                  settle({ ok: true, kind: "admitted" });
                  if (isAgentBot) {
                    // A real body event proves admission when turn_start on
                    // the separate unified SSE connection did not arrive first.
                    promoteAdmittedStream(streamKey, botId, userMessage.id);
                  }

                  // Interactive AskUserQuestion: the SDK holds a bounded live
                  // wait, then defers. Store the bridge deadline with the prompt;
                  // the answer endpoint decides whether this stream resumes or
                  // the client must dispatch a continuation turn.
                  if (parsed?.object === "tool.await_result") {
                    const toolUseId = typeof parsed.tool_use_id === "string"
                      ? parsed.tool_use_id
                      : "";
                    if (toolUseId) {
                      const targetBotId =
                        typeof parsed.bot_id === "string" && parsed.bot_id
                          ? parsed.bot_id
                          : botId;
                      useChatStore.getState().setPendingQuestion(targetBotId, {
                        toolUseId,
                        toolName: typeof parsed.tool_name === "string"
                          ? parsed.tool_name
                          : "AskUserQuestion",
                        arguments: parsed.arguments,
                        turnId: typeof parsed.turn_id === "string"
                          ? parsed.turn_id
                          : null,
                        sessionKey: typeof parsed.session_key === "string"
                          ? parsed.session_key
                          : null,
                        receivedAt: Date.now(),
                        liveDeadline: typeof parsed.live_deadline === "string"
                          ? parsed.live_deadline : null,
                      });
                      chatDebug("tool", streamKey, {
                        toolUseId,
                        botId: targetBotId,
                      });
                      // Stamp the SDK tool_use id + real backend turn id onto
                      // THIS stream's AskUserQuestion activity card right now,
                      // from the await chunk.  The card otherwise only gets its
                      // toolUseId from the unified `tool_start` SSE event, which
                      // can lag or be missed — and without it the inline picker
                      // can't pair the card to its pending row, so it never
                      // shows live (only after a reload hydrates).  Both the
                      // tool_call delta and this await chunk ride the same
                      // originating stream, so the card already exists here.
                      const awaitTurnId =
                        typeof parsed.turn_id === "string" ? parsed.turn_id : null;
                      const umId = userMessage.id;
                      updateCurrentStream((prev) => {
                        const list = prev.pendingActivity[umId];
                        if (!list) return prev;
                        let changed = false;
                        const next = list.map((c) => {
                          if (
                            isAskUserQuestionCall(c) &&
                            c.toolUseId !== toolUseId
                          ) {
                            changed = true;
                            return {
                              ...c,
                              toolUseId,
                              turnId: awaitTurnId ?? c.turnId,
                            };
                          }
                          return c;
                        });
                        if (!changed) return prev;
                        return {
                          ...prev,
                          pendingActivity: {
                            ...prev.pendingActivity,
                            [umId]: next,
                          },
                        };
                      });
                    }
                    continue;
                  }

                  if (parsed?.object === "chat.completion.session_resumed") {
                    handleSessionResumed(parsed, { botId, userMessageId: userMessage.id });
                    continue;
                  }

                  if (parsed?.object === "chat.completion.usage") {
                    const liveUsage = parseTurnUsageEvent(parsed, botId, userMessage.id);
                    if (liveUsage) publishLiveTurnUsage(liveUsage);
                    continue;
                  }

                  if (parsed?.object === "service.warning") {
                    // llm-bawt sends `warnings: string[]` (e.g.
                    // "stream_interrupted: <backend error>"); older shapes
                    // used a single `message` string. Accept both.
                    const msgs: string[] = Array.isArray(parsed.warnings)
                      ? parsed.warnings.map((w: unknown) => String(w))
                      : [typeof parsed.message === "string" ? parsed.message : JSON.stringify(parsed)];
                    for (const msg of msgs) chatDebug("warn", streamKey, msg);
                    updateCurrentStream((prev) => ({
                      ...prev,
                      warnings: [...prev.warnings, ...msgs],
                    }));
                    continue;
                  }

                  const choice = parsed.choices?.[0];
                  if (!choice) continue;
                  const delta = choice.delta;

                  // Track finish_reason to detect thought boundaries (e.g. after tool calls)
                  const finishReason = choice.finish_reason;
                  if (finishReason === "tool_calls" || finishReason === "function_call") {
                    needsThoughtBreak = true;
                  } else if (finishReason) {
                    sawProtocolTerminal = true;
                  }
                  if (delta?.tool_calls) {
                    chatDebug("tool", streamKey, (delta.tool_calls as Array<{ index: number; id?: string; function?: { name?: string } }>).map((tc: { index: number; id?: string; function?: { name?: string } }) => ({ idx: tc.index, name: tc.function?.name, id: tc.id })));
                    const umId = userMessage.id;
                    const toolCalls = delta.tool_calls as Array<{
                      index: number;
                      id?: string;
                      type?: string;
                      function?: { name?: string; arguments?: string };
                      // Authoritative char offset from the server (TASK-367). When
                      // present, use it verbatim so the live-streamed tool anchor is
                      // byte-identical to the refresh render; fall back to the local
                      // running count only for producers that don't stamp it.
                      text_offset?: number;
                    }>;
                    for (const tc of toolCalls) {
                      if (tc.id && seenToolIds.has(tc.id)) continue;
                      if (tc.id) seenToolIds.add(tc.id);
                      toolsSeen++;
                    }
                    updateCurrentStream((prev) => {
                      const existing = prev.pendingActivity[umId] || [];
                      let nextGlobalIndex = existing.reduce(
                        (maxIdx, call) => Math.max(maxIdx, call.index),
                        -1,
                      ) + 1;
                      let nextCalls = existing;

                      for (const tc of toolCalls) {
                        const toolName = tc.function?.name || "tool";
                        let args: unknown = null;
                        if (tc.function?.arguments) {
                          try {
                            args = JSON.parse(tc.function.arguments);
                          } catch {
                            args = tc.function.arguments;
                          }
                        }
                        const existingCall = tc.id
                          ? nextCalls.find((call) => call.callId === tc.id)
                          : undefined;
                        const stableIndex = existingCall?.index ?? nextGlobalIndex++;
                        nextCalls = upsertStreamingToolCall(nextCalls, {
                          messageId: umId,
                          index: stableIndex,
                          iteration: 1,
                          name: toolName,
                          arguments: args,
                          status: "pending",
                          callId: tc.id,
                          textOffset: tc.text_offset != null
                            ? tc.text_offset + clientBreakChars
                            : accumulatedContent.length,
                        });
                      }

                      return {
                        ...prev,
                        pendingActivity: {
                          ...prev.pendingActivity,
                          [umId]: nextCalls,
                        },
                      };
                    });
                  }

                  const content = delta?.content || "";
                  if (content) {
                    const now = Date.now();
                    const paused = lastContentAt > 0 && now - lastContentAt >= STREAM_PAUSE_NEWLINE_MS;
                    const thoughtBreak = needsThoughtBreak && content.trim().length > 0;
                    // Client-side paragraph breaks are a PLAIN-CHAT affordance only.
                    // Agent backends get authoritative \n\n breaks from the server at
                    // tool→text transitions, counted into the SAME char budget that
                    // stamps each tool's textOffset (chat_streaming.py `_text_chars` →
                    // interleave.ts). Injecting an extra, uncounted \n\n here desyncs
                    // those offsets: every inserted break shifts later tool anchors 2
                    // chars early, so buildParts slices mid-word and the tail of the
                    // pre-tool word orphans into the next bubble (the "text split
                    // between the tools" bug — TASK-286 interleaving regression).
                    const needsLineBreak =
                      !isAgentBot &&
                      (paused || thoughtBreak) &&
                      content.trim().length > 0 &&
                      accumulatedContent.trim().length > 0 &&
                      !accumulatedContent.endsWith("\n") &&
                      !content.startsWith("\n");

                    if (needsLineBreak) {
                      accumulatedContent += "\n\n";
                      clientBreakChars += 2;
                    }
                    needsThoughtBreak = false;

                    accumulatedContent += content;
                    lastContentAt = now;
                    // Buffer the latest snapshot; the rAF flush will pick it up
                    // on the next repaint. Tokens arriving inside the same frame
                    // coalesce to a single setStreams call.
                    pendingContentSnapshot = accumulatedContent;
                    scheduleContentFlush();
                  }

                  // Model reasoning ("thinking") — a SEPARATE lane. Accumulated
                  // independently and never merged into `content`, so it can't
                  // reach the saved message (TASK-301). Backends emit
                  // `reasoning_content` (preferred) or `reasoning`.
                  const reasoning: string =
                    delta?.reasoning_content ?? delta?.reasoning ?? "";
                  if (reasoning) {
                    const reasoningNow = Date.now();
                    if (
                      lastReasoningAt > 0 &&
                      reasoningNow - lastReasoningAt >= REASONING_IDLE_MS &&
                      accumulatedReasoning.trim().length > 0
                    ) {
                      accumulatedReasoningBreakOffsets.push(accumulatedReasoning.length);
                    }
                    accumulatedReasoning += reasoning;
                    lastReasoningAt = reasoningNow;
                    pendingReasoningSnapshot = accumulatedReasoning;
                    pendingReasoningUpdatedAt = reasoningNow;
                    pendingReasoningBreakOffsetsSnapshot = [
                      ...accumulatedReasoningBreakOffsets,
                    ];
                    // Stamp this run with the current content offset (same anchor
                    // tool calls use). Append to the open segment while content
                    // hasn't moved; otherwise start a new one — that boundary is
                    // exactly where the next bubble/tool will slot in.
                    const offset = accumulatedContent.length;
                    const open =
                      accumulatedReasoningSegments[accumulatedReasoningSegments.length - 1];
                    if (open && open.offset === offset && (open.tools ?? 0) === toolsSeen) {
                      open.text += reasoning;
                    } else {
                      accumulatedReasoningSegments.push({ offset, text: reasoning, tools: toolsSeen });
                    }
                    pendingReasoningSegmentsSnapshot = accumulatedReasoningSegments.map(
                      (s) => ({ ...s }),
                    );
                    scheduleContentFlush();
                  }
                } catch (error) {
                  // One bad chunk must not end the reply; turn end reloads it.
                  lostChunk = true;
                  console.error("[ChatStreamContext] Stream chunk failed", {
                    type: parsed?.object, turnId: parsed?.turn_id ?? null, userMessageId: userMessage.id,
                  }, error);
                }
              }
            }

            chatDebug("done", streamKey, { chunks: chunkCount, bytes: totalBytes, contentLen: accumulatedContent.length });

            // Flush any unwritten tokens synchronously before flipping status,
            // so the final UI state always shows the complete message.
            flushPendingContent();
            updateCurrentStream((prev) => ({
              ...prev,
              status: "idle",
              protocolComplete: sawProtocolTerminal,
            }));
            // TASK-2767: the whole reply arrived here; turn end needn't reload history.
            if (isCurrent() && sawProtocolTerminal && !lostChunk) markStreamDelivered(botId, assistantMessageId, accumulatedContent);
            settle({ ok: true, kind: "complete" });
            finish({ ok: true, kind: "complete" });
          } catch (err: unknown) {
            settle({ ok: false, error: describeStreamFailure(err).message });
            finish({ ok: false, error: describeStreamFailure(err).message });
            if (!isCurrent()) return;
            const failure = describeStreamFailure(err);
            chatDebug(failure.aborted ? "abort" : "err", streamKey, err);
            if (!failure.aborted) console.error("[ChatStreamContext] Stream error:", err);
            flushPendingContent();
            updateCurrentStream((prev) => ({
              ...prev,
              status: "error",
              error: failure.message,
            }));
          }
        })().finally(() => {
          settle({ ok: false, error: UNCONFIRMED_DELIVERY });
          finish({ ok: false, error: UNCONFIRMED_DELIVERY });
        });
      } catch (err: unknown) {
        settle({ ok: false, error: describeStreamFailure(err).message });
        finish({ ok: false, error: describeStreamFailure(err).message });
        if (!isCurrent()) return;
        const failure = describeStreamFailure(err);
        chatDebug(failure.aborted ? "abort" : "err", streamKey, err);
        if (!failure.aborted) console.error("[ChatStreamContext] Stream start error:", err);
        updateCurrentStream((prev) => ({
          ...prev,
          status: "error",
          error: failure.message,
        }));
        if (!failure.aborted) throw err;
      }
      })();
    },
    [updateStream, promoteAdmittedStream, avatarVisibleRef, animationCatalogRef],
  );

  const cancelStream = useCallback((botId?: string) => {
    if (botId) {
      // Cancel all streams belonging to this bot
      // (stream keys may be botId for non-agent bots or userMessageId for agent bots).
      // Abort and save now: React may run a state updater later, or twice.
      const cancelled = Object.entries(streamRefs.current)
        .filter(([key, stream]) => stream.botId === botId || key === botId);
      for (const [key, stream] of cancelled) {
        abortRefs.current[key]?.abort();
        commitPartialOnCancel(stream);
        delete streamRefs.current[key];
        delete flushRefs.current[key];
        delete abortRefs.current[key];
      }
      setStreams((prev) => {
        const next = { ...prev };
        for (const [key] of cancelled) delete next[key];
        return next;
      });
    } else {
      // Cancel all
      for (const controller of Object.values(abortRefs.current)) {
        controller.abort();
      }
      for (const stream of Object.values(streamRefs.current)) {
        commitPartialOnCancel(stream);
      }
      abortRefs.current = {};
      streamRefs.current = {};
      flushRefs.current = {};
      setStreams({});
    }
  }, []);

  // The live-stream user-message re-key helper was DELETED in EPIC TASK-217 /
  // P3: the stream's userMessageId is a canonical UUID from birth and never
  // gets swapped to a server id mid-turn, so there is nothing to re-key.

  const clearStream = useCallback((botId?: string, userMessageId?: string) => {
    setStreams((prev) => {
      if (botId) {
        // Clear all completed/errored streams for this bot
        const next = { ...prev };
        let changed = false;
        for (const [key, stream] of Object.entries(prev)) {
          // A concurrent send may still be awaiting admission when an older
          // project-chat refresh clears finished transports for this bot.
          if ((stream.botId === botId || key === botId) &&
              (!userMessageId || stream.userMessageId === userMessageId) &&
              stream.status !== "streaming" && stream.status !== "admitting") {
            delete streamRefs.current[key];
            delete flushRefs.current[key];
            delete abortRefs.current[key];
            delete next[key];
            changed = true;
          }
        }
        return changed ? next : prev;
      }
      // Clear all non-streaming
      const next: Record<string, ActiveStream> = {};
      for (const [key, stream] of Object.entries(prev)) {
        if (stream.status === "streaming" || stream.status === "admitting") {
          next[key] = stream;
        } else {
          delete streamRefs.current[key];
          delete flushRefs.current[key];
          delete abortRefs.current[key];
        }
      }
      return next;
    });
  }, []);

  // Backward compat: activeStream is null (consumers should use streams[botId])
  const value: ChatStreamContextValue = React.useMemo(
    () => ({
      streams,
      activeStream: null,
      getStreamsForBot,
      startStream,
      cancelStream,
      clearStream,
    }),
    [streams, getStreamsForBot, startStream, cancelStream, clearStream],
  );

  // Compute the streaming-bot Set with a stable key. The Set reference only
  // changes when the *contents* of the set change (bots enter/leave
  // streaming), not when token content changes within a stream. Consumers of
  // useChatStreamSummary() therefore re-render only on turn boundaries.
  const streamingBotIdsKey = React.useMemo(() => {
    const ids = new Set<string>();
    for (const s of Object.values(streams)) {
      if (s.status === "streaming") ids.add(s.botId);
    }
    return Array.from(ids).sort().join(",");
  }, [streams]);

  const streamingBotIds = React.useMemo(
    () => new Set<string>(streamingBotIdsKey ? streamingBotIdsKey.split(",") : []),
    [streamingBotIdsKey],
  );

  const summary = React.useMemo<ChatStreamSummary>(
    () => ({ streamingBotIds }),
    [streamingBotIds],
  );

  const actions = useStableChatStreamActions(streams, startStream, cancelStream, clearStream);

  return (
    <ChatStreamContext.Provider value={value}>
      <ChatStreamActionsContext.Provider value={actions}>
        <ChatStreamSummaryContext.Provider value={summary}>
          {children}
        </ChatStreamSummaryContext.Provider>
      </ChatStreamActionsContext.Provider>
    </ChatStreamContext.Provider>
  );
}
