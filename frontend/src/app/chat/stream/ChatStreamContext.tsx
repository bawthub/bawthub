"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { chatDebug } from "../chatDebug";
import { useChatStore } from "../useChatStore";
import type { ActiveStream, ChatStreamContextValue, StartStreamParams } from "./streamTypes";
export type { ActiveStream, ChatRequestMessage, ChatStreamContextValue, StreamMessage, StreamStatus } from "./streamTypes";
import { ChatStreamActionsContext, useStableChatStreamActions } from "./chatStreamActions";
export { useChatStreamActions, type ChatStreamActions } from "./chatStreamActions";
import { useActiveTurnsReconcile } from "../useActiveTurnsReconcile";
import { makeMessageId } from "../makeMessageId";
import { buildAssistantCommitPatch } from "./buildAssistantCommitPatch";
import { findTurnReply, replyText } from "../turns/settleTurn";
import { chatRequestBody } from "./chatRequestBody";
import { endRunWithError, readChatStream } from "./readChatStream";
import type { StreamRun } from "./streamRun";
import { describeStreamFailure, responseFailure, SendUnconfirmedError } from "./streamFailure";
import { orphanedStreamKeys } from "./orphanedStreams";
import { retireTerminalStreams } from "./terminalStreamCleanup";
import { closeStreamDelivery, openStreamDelivery } from "./deliveredStreams";
import { settleOnce, type DeliveryOutcome, type DeliverySettler } from "./deliveryOutcome";
import { useVoiceCall } from "../../VoiceCallContext";
import { useAvatarAnimations } from "../../avatar/useAnimationCatalog";
import { useMirrorRef } from "../useMirrorRef";
import { noteSentMessage } from "../voice/speakerClaims";
import { useSideChats } from "../sideChat/sideChatStore";
import { onAppEvent } from "@/lib/appEvents";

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
    return onAppEvent("app:turn-complete", (detail) => {
      if (!detail?.bot_id || !detail.turn_id) return;
      const retired = retireTerminalStreams(detail, streamRefs.current, abortRefs.current, flushRefs.current);
      if (retired.length) setStreams((prev) => {
        const next = { ...prev };
        for (const key of retired) if (!streamRefs.current[key]) delete next[key];
        return next;
      });
    });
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
    return onAppEvent("app:turn-announced", (turn) => {
      if (!turn?.bot_id || !turn.trigger_message_id) return;
      // An agent bot's stream is keyed by its message, any other bot's by the bot.
      for (const key of [turn.trigger_message_id, turn.bot_id]) {
        const stream = streamRefs.current[key];
        if (stream?.botId !== turn.bot_id || stream.userMessageId !== turn.trigger_message_id ||
            (turn.assistant_message_id && stream.assistantMessageId !== turn.assistant_message_id)) continue;
        deliveryRefs.current[key]?.({ ok: true, kind: "admitted" });
        updateStream(key, (prev) => ({ ...prev, turnStarted: true }));
        promoteAdmittedStream(key, turn.bot_id, turn.trigger_message_id);
      }
    });
  }, [promoteAdmittedStream, updateStream]);

  const getStreamsForBot = useCallback((botId: string): ActiveStream[] => {
    return Object.values(streams).filter((s) => s.botId === botId);
  }, [streams]);

  const startStream = useCallback(async (params: StartStreamParams): Promise<void> => {
    const { botId, userMessage, isAgentBot, sessionId, onDelivery, onStreamEnd } = params;
    const userMessageId = userMessage.id;
    const side = params.lane === "side";
    // Agent bots support concurrent streams, so each message gets its own
    // slot. Other bots have one stream; a new send replaces it.
    const key = isAgentBot ? userMessageId : botId;
    // TASK-3276: the reply to this message is read aloud on this device.
    noteSentMessage(botId, userMessageId);
    if (!isAgentBot) {
      abortRefs.current[botId]?.abort();
      delete abortRefs.current[botId];
    }

    const assistantMessageId = makeMessageId();
    if (side) useSideChats.getState().recordLane(null, [userMessageId, assistantMessageId]);
    const initial: ActiveStream = {
      botId,
      userId: params.userId,
      userMessageId,
      assistantMessageId,
      sessionId,
      status: isAgentBot ? "admitting" : "streaming",
      content: "",
      reasoning: "",
      reasoningUpdatedAt: null,
      reasoningSegments: [],
      userMessage,
      assistantMessage: {
        id: assistantMessageId,
        role: "assistant",
        content: "",
        timestamp: new Date().toISOString(),
        ...(params.assistantAuthor ? { author: params.assistantAuthor } : {}),
      },
      pendingActivity: { [userMessageId]: [] },
      warnings: [],
      startedAt: Date.now(),
    };
    streamRefs.current[key] = initial;
    setStreams((prev) => ({ ...prev, [key]: initial }));

    // Point this bot's live events at the message before the request starts:
    // a tool_start can arrive on the app stream before ChatUI's projection
    // effect runs, and would otherwise be keyed under its raw turn_id and never
    // render under the user message.
    if (!isAgentBot) {
      useChatStore.getState().setLastStreamUserMsgId(botId, userMessageId);
      useChatStore.getState().setActiveStreamMessageId(botId, userMessageId);
    }

    const controller = new AbortController();
    abortRefs.current[key] = controller;
    const isCurrent = () => abortRefs.current[key] === controller && !controller.signal.aborted;
    // Exactly one authoritative outcome for callers that must report "sent".
    const settle: DeliverySettler = settleOnce((outcome) => {
      if (deliveryRefs.current[key] === settle) delete deliveryRefs.current[key];
      onDelivery?.(outcome);
    });
    if (onDelivery) deliveryRefs.current[key] = settle;
    // TASK-2767: turn end may wait on this stream's outcome; every end closes it.
    openStreamDelivery(botId, assistantMessageId);
    const run: StreamRun = {
      key, botId, userMessageId, assistantMessageId, isAgentBot, isCurrent, settle,
      refuseOnGate: params.refuseOnGate ?? side,
      update: (updater) => { if (isCurrent()) updateStream(key, updater); },
      promote: () => promoteAdmittedStream(key, botId, userMessageId),
      remove: () => {
        delete abortRefs.current[key];
        delete streamRefs.current[key];
        delete flushRefs.current[key];
        setStreams((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      },
      onFlush: (flush) => { flushRefs.current[key] = flush; },
      finish: settleOnce((outcome: DeliveryOutcome) => {
        closeStreamDelivery(botId, assistantMessageId);
        onStreamEnd?.(outcome);
      }),
      onRefused: params.onRefused,
    };

    try {
      const body = chatRequestBody(params, assistantMessageId, {
        visible: avatarVisibleRef.current, animations: animationCatalogRef.current,
      });
      chatDebug("req", key, {
        botId, userId: body.user, msgs: body.messages.length, augmentMemory: body.augment_memory,
        forwardFullMessageList: body.forward_full_message_list, attachments: userMessage.attachmentIds?.length ?? 0,
      });
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      }).catch((error: unknown) => {
        throw controller.signal.aborted ? error : new SendUnconfirmedError(error instanceof Error ? error.message : String(error));
      });
      if (!response.ok) {
        chatDebug("err", key, { status: response.status, statusText: response.statusText });
        throw await responseFailure(response);
      }
      chatDebug("res", key, { status: response.status, contentType: response.headers.get("content-type") });
      const reader = response.body?.getReader();
      if (!reader) throw new Error("No response body");
      // Accepted: the caller goes on while the reply streams in.
      void readChatStream(reader, run);
    } catch (err: unknown) {
      const current = isCurrent();
      // The reply had already started: the message was sent and only this
      // connection was lost, as when a body breaks off midway (TASK-4261).
      if (current && err instanceof SendUnconfirmedError && streamRefs.current[key]?.turnStarted) {
        endRunWithError(run, err, "Connection lost after the reply started");
        return;
      }
      // The sender keeps this message and tries again. Its slot goes without
      // ever showing an error, or the pane could paint a ❌ for it (TASK-4160).
      if (current && params.holds?.(err)) {
        const { message } = describeStreamFailure(err);
        run.settle({ ok: false, error: message });
        run.finish({ ok: false, error: message });
        run.remove();
        throw err;
      }
      endRunWithError(run, err, "Stream start error");
      if (current && !describeStreamFailure(err).aborted) throw err;
    }
  }, [updateStream, promoteAdmittedStream, avatarVisibleRef, animationCatalogRef]);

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
