"use client";

import { useEffect, useMemo, useState } from "react";
import { onAppResync } from "@/lib/appResync";
import { runResumeScan } from "./history/resumeScan";
import { useChatStream, type ActiveStream } from "./stream/ChatStreamContext";
import { isPrivateSession, threadShowsSession } from "./threads/privateSessions";
import { useSideChats } from "./sideChat/sideChatStore";
import { liveTurns } from "./turns/liveTurns";
import { startingQueuedMessageIds, useStartingOrdinaryTurns } from "./turns/startingQueuedTurns";
import { useChatStore } from "./useChatStore";
import { optimisticReplyStartedAt, useOptimisticReply } from "./stream/optimisticReply";
import { mergeActivityCalls } from "./activity/agentActivity";
import type { ReasoningSegment } from "./interleave";
import { buildTurnModel, type TurnModel } from "./turnModel";

export interface MessageStreamState {
  isStreaming: boolean;
  startedAt: number | null;
}

const IDLE: MessageStreamState = { isStreaming: false, startedAt: null };

/** Stream phase per assistant message id. Content flushes don't change a
 *  phase, so selectStreamPhases keeps this map's identity across them and
 *  rows depending on it stay memoized while tokens arrive (TASK-1339). */
export type MessageStreamPhases = Readonly<Record<string, MessageStreamState>>;

const NO_PHASES: MessageStreamPhases = {};

const samePhase = (a: MessageStreamState | undefined, b: MessageStreamState) =>
  !!a && a.isStreaming === b.isStreaming && a.startedAt === b.startedAt;

/** Pure: project streams to phases, reusing `previous` (and each unchanged
 *  entry) when no stream's assistant id, status or start time changed. */
export function selectStreamPhases(
  streams: Record<string, ActiveStream>,
  previous: MessageStreamPhases = NO_PHASES,
): MessageStreamPhases {
  const next: Record<string, MessageStreamState> = {};
  for (const stream of Object.values(streams)) {
    const id = stream.assistantMessageId;
    if (!id || id in next) continue; // first match wins, as before
    const phase = stream.status === "streaming"
      ? { isStreaming: true, startedAt: stream.startedAt }
      : IDLE;
    next[id] = samePhase(previous[id], phase) ? previous[id] : phase;
  }
  const ids = Object.keys(next);
  if (ids.length === Object.keys(previous).length && ids.every((id) => next[id] === previous[id])) {
    return previous;
  }
  return ids.length ? next : NO_PHASES;
}

/** Hook form: phases that change identity only when a phase changes. Uses the
 *  documented "adjust state during render" pattern (no ref read in render). */
export function useStreamPhases(streams: Record<string, ActiveStream>): MessageStreamPhases {
  const [phases, setPhases] = useState(() => selectStreamPhases(streams));
  const next = selectStreamPhases(streams, phases);
  if (next !== phases) setPhases(next);
  return next;
}

export function getMessageStreamState(
  phases: MessageStreamPhases,
  messageId: string | undefined,
): MessageStreamState {
  return (messageId && phases[messageId]) || IDLE;
}

export interface InFlightTurnState {
  /** True iff a live HTTP stream OR a tracked pending agent turn targets this user message. */
  isInFlight: boolean;
  /** Live-stream accumulated content, falling back to the persisted partial response from the turn log. */
  content: string;
  /** Live-stream accumulated model reasoning ("thinking") for this turn.
   *  On the resume/partial path, seeded from turn_logs.reasoning (TASK-360/P4)
   *  so a cold reload recovers already-produced reasoning. */
  reasoning: string;
  /** Offset-stamped reasoning runs for inline interleaving (think → tool →
   *  bubble → think → …). Empty on the resume/partial path (segments are
   *  live-only; the resumed reasoning renders as a single block). */
  reasoningSegments: ReasoningSegment[];
  /** Epoch ms when streaming started (for the elapsed-time pill). */
  startedAt: number | null;
  /** True when the in-flight turn errored — UI may render a different cursor. */
  isErrored: boolean;
}

const NOT_IN_FLIGHT: InFlightTurnState = {
  isInFlight: false,
  content: "",
  reasoning: "",
  reasoningSegments: [],
  startedAt: null,
  isErrored: false,
};

export interface ActiveBotStreamState {
  /** Live (or most-recently-settled) SSE content for this bot. */
  content: string;
  /** Same normalized model the full AssistantTurn renderer consumes. */
  model: TurnModel | null;
  /** True while tokens are still arriving. */
  isStreaming: boolean;
  /** True if any stream for this bot exists in the context map. */
  hasStream: boolean;
}

const NO_ACTIVE_STREAM: ActiveBotStreamState = {
  content: "",
  model: null,
  isStreaming: false,
  hasStream: false,
};

/** Live-stream state resolved by botId alone — no userMessageId required.
 *  For passive viewers (relay/tasks popup) that observe a stream they didn't
 *  initiate and therefore can't key it by user message. Reads the same
 *  ChatStreamContext authority as useInFlightTurn, so it updates live on every
 *  token flush instead of waiting for the turn to commit to Zustand.
 *  Prefers an actively-streaming stream; otherwise the settled one still in the
 *  map (removed only on clearStream). */
export function useActiveBotStream(botId: string): ActiveBotStreamState {
  const { streams } = useChatStream();
  // Subscribe to one stable store object. Selectors that return `[]` inline create
  // a new snapshot every read and can drive useSyncExternalStore into a render
  // loop when this passive viewer mounts before chat state exists.
  const fallbackBot = useChatStore((state) => state.bots[botId]);
  const fallbackTurnIds = useChatStore((state) => state.activeTurnsByBot[botId]);
  const activeTurnId = fallbackTurnIds?.at(-1) ?? "";
  // These viewers show the bot's ordinary chat: a private turn is only "busy".
  const inPrivate = useChatStore((state) => isPrivateSession(state.liveTurnInfo[activeTurnId]?.sessionId));
  const activeTurnMessageId = activeTurnId
    ? fallbackBot?.turnToMessageId[activeTurnId] ?? activeTurnId
    : "";
  const fallbackMessageId = fallbackBot && !inPrivate
    ? fallbackBot.activeStreamMessageId ||
      activeTurnMessageId ||
      fallbackBot.lastStreamUserMsgId ||
      Object.keys(fallbackBot.partialResponseByUserMsgId).at(-1) ||
      Object.keys(fallbackBot.activityByMessageId).at(-1) ||
      ""
    : "";
  const fallbackContent = fallbackMessageId
    ? fallbackBot?.partialResponseByUserMsgId[fallbackMessageId] ?? ""
    : "";
  const fallbackCalls = fallbackMessageId
    ? fallbackBot?.activityByMessageId[fallbackMessageId] ?? []
    : [];
  const fallbackStreaming = (fallbackTurnIds?.length ?? 0) > 0;

  let picked: ActiveStream | null = null;
  for (const stream of Object.values(streams)) {
    if (stream.botId !== botId) continue;
    if (stream.status === "streaming") {
      picked = stream;
      break;
    }
    if (!picked) picked = stream;
  }

  // A settled local stream may remain in context after a newer turn starts in
  // another tab/bridge. Never let that stale snapshot shadow the SSE-driven
  // active turn in Zustand; Relay must follow the same lifecycle authority as
  // the bot rail and timeline ordering.
  if (picked?.status === "streaming") {
    const localCalls = picked.pendingActivity[picked.userMessageId] ?? [];
    const storeCalls = fallbackBot?.activityByMessageId[picked.userMessageId] ?? fallbackCalls;
    const calls = mergeActivityCalls(localCalls, storeCalls);
    return {
      content: picked.content,
      model: buildTurnModel({
        content: picked.content,
        calls,
        streaming: true,
        botId,
      }),
      isStreaming: true,
      hasStream: true,
    };
  }

  if (fallbackStreaming || fallbackContent || fallbackCalls.length > 0) {
    return {
      content: fallbackContent,
      model: buildTurnModel({
        content: fallbackContent,
        calls: fallbackCalls,
        streaming: fallbackStreaming,
        botId,
      }),
      isStreaming: fallbackStreaming,
      hasStream: true,
    };
  }

  if (picked) {
    const localCalls = picked.pendingActivity[picked.userMessageId] ?? [];
    return {
      content: picked.content,
      model: buildTurnModel({
        content: picked.content,
        calls: localCalls,
        streaming: false,
        botId,
      }),
      isStreaming: false,
      hasStream: true,
    };
  }

  return NO_ACTIVE_STREAM;
}

export function useInFlightTurn(
  botId: string,
  userMessageId: string | undefined,
): InFlightTurnState {
  const { streams } = useChatStream();
  const partial = useChatStore(
    (s) => (userMessageId ? s.bots[botId]?.partialResponseByUserMsgId?.[userMessageId] ?? "" : ""),
  );
  // TASK-360 (P4): resumed partial reasoning ("thinking") from the turn-log.
  const partialReasoning = useChatStore(
    (s) => (userMessageId ? s.bots[botId]?.partialReasoningByUserMsgId?.[userMessageId] ?? "" : ""),
  );
  // TASK-506: resumed turn's start time (epoch ms, from turn_logs.created_at).
  // Present iff the resume scan matched a still-in-flight turn to this message,
  // so it doubles as the "in-flight at zero content" signal AND the pill clock.
  const partialStartedAt = useChatStore(
    (s) => (userMessageId ? s.bots[botId]?.partialStartedAtByUserMsgId?.[userMessageId] ?? null : null),
  );

  const optimisticStartedAt = useOptimisticReply((s) => optimisticReplyStartedAt(s, botId, userMessageId));

  if (!userMessageId) return NOT_IN_FLIGHT;

  let liveStream: ActiveStream | null = null;
  for (const s of Object.values(streams)) {
    if (s.botId === botId && s.userMessageId === userMessageId) {
      liveStream = s;
      break;
    }
  }

  if (liveStream) {
    return {
      // Admission paints the placeholder on send (TASK-2067). A queue receipt
      // deletes the stream and a refusal errors it, so neither leaves a shell.
      isInFlight: liveStream.status === "streaming" || liveStream.status === "admitting",
      content: liveStream.content || partial,
      // Live reasoning wins; fall back to the resumed partial so a cold reload
      // mid-turn keeps showing already-produced reasoning until live catches up.
      reasoning: liveStream.reasoning || partialReasoning,
      reasoningSegments: liveStream.reasoningSegments || [],
      startedAt: liveStream.startedAt,
      isErrored: liveStream.status === "error",
    };
  }

  // TASK-2067: typing dots while the send's active-turn lookup runs.
  if (optimisticStartedAt != null && !partial && !partialReasoning) {
    return { ...NOT_IN_FLIGHT, isInFlight: true, startedAt: optimisticStartedAt };
  }

  // Resume path (no live stream on this consumer). A stashed startedAt means the
  // resume scan matched a still-in-flight turn — so the turn is in flight even
  // with zero content (pure thinking phase), and the elapsed pill has a clock to
  // tick against. Fall back to content-presence for any legacy path that stashed
  // a partial without a startedAt.
  if (partialStartedAt != null || partial || partialReasoning) {
    return {
      isInFlight: true,
      content: partial,
      reasoning: partialReasoning,
      reasoningSegments: [],
      startedAt: partialStartedAt,
      isErrored: false,
    };
  }

  return NOT_IN_FLIGHT;
}

/** A bot's newest reply, whichever way it reached this window. */
export type NewestReply = Pick<ActiveStream, "userMessageId" | "content" | "status"> & {
  userMessage: Pick<ActiveStream["userMessage"], "content">;
  /** Set while the words are still arriving in this bot's chat store. `content`
   *  is empty then: read them with useReplyText or replyTextNow, so a token
   *  re-renders only what shows it, not the whole avatar page. */
  arrivingFor?: string;
};

const replyTextIn = (s: ReturnType<typeof useChatStore.getState>, reply: NewestReply | null) =>
  (reply?.arrivingFor ? s.bots[reply.arrivingFor]?.partialResponseByUserMsgId[reply.userMessageId] : reply?.content) ?? "";

/** The reply's words so far, re-rendering the caller as they arrive. */
export const useReplyText = (reply: NewestReply | null) => useChatStore((s) => replyTextIn(s, reply));

/** The reply's words so far, for code that reads them every frame. */
export const replyTextNow = (reply: NewestReply | null) => replyTextIn(useChatStore.getState(), reply);

interface Followed {
  botId: string;
  userMessageId: string;
  assistantMessageId: string | null;
}

/**
 * The bot's newest reply, wherever this window receives it (TASK-4607).
 *
 * A plain bot answers on the send's own stream. An agent bot's send only gets
 * a queue receipt there, which removes the stream; its turn then arrives on the
 * app stream, into the chat store, as every reply this window didn't ask for
 * does. The chat reads both; this is the same for the avatar page, which may
 * have no chat open. Once a turn ends, its saved message is the reply until
 * another starts. Main only: a Side or private reply shows in its own chat.
 */
export function useNewestReply({ botId, userId, isAgentBot, inCall, chatShown }: {
  botId: string;
  userId: string;
  isAgentBot: boolean;
  /** In a call with this bot, whose turns the call itself reports. */
  inCall: boolean;
  /** This bot's chat is mounted, and recovers running turns itself. */
  chatShown: boolean;
}): { reply: NewestReply | null; ownStream: ActiveStream | null } {
  const { streams } = useChatStream();
  const sideSessions = useSideChats((s) => s.sessions);
  const sideTurns = useSideChats((s) => s.sideTurns);
  const sideMessages = useSideChats((s) => s.sideMessages);
  const inMain = (messageId: string, sessionId: string | null | undefined) =>
    !sideMessages[messageId] && !(sessionId && sideSessions[sessionId]) && threadShowsSession(null, sessionId);
  const direct = Object.values(streams)
    .filter((stream) => stream.botId === botId && inMain(stream.userMessageId, stream.sessionId))
    .reduce<ActiveStream | null>((a, b) => (a && a.startedAt >= b.startedAt ? a : b), null);

  const running = useChatStore((s) => liveTurns(botId, s)
    .findLast((turn) => turn.userMessageId && !sideTurns[turn.turnId] && inMain(turn.userMessageId, turn.sessionId))?.turnId ?? null);
  const info = useChatStore((s) => (running ? s.liveTurnInfo[running] : undefined));
  const startingId = useStartingOrdinaryTurns((s) =>
    startingQueuedMessageIds(
      Object.fromEntries(Object.entries(s.messages).filter(([id]) => !sideMessages[id])), botId, { isAgentBot, botBusy: !!running }).values().next().value ?? null);

  const ownTurn = !!direct && direct.userMessageId === info?.userMessageId;
  // The send's own stream counts once it has words: an agent bot's turn marks it
  // streaming, but may write only to the store. A stream that just closed still
  // holds its turn's words until turn_complete.
  const directLive = direct?.content ? direct.status === "streaming" || ownTurn
    : direct?.status === "streaming" && !!info && !ownTurn;
  // With nothing running, that send is the newest turn from the moment it's sent.
  // One still being admitted may only be queued behind the running reply.
  const sending = !inCall && !info && !directLive && (direct?.status === "admitting" || direct?.status === "streaming");
  const liveId = inCall || directLive || sending ? null : info?.userMessageId ?? startingId;
  const liveReplyId = info?.assistantMessageId ?? null;

  const [followed, setFollowed] = useState<Followed | null>(null);
  if (liveId) {
    if (followed?.botId !== botId || followed.userMessageId !== liveId || followed.assistantMessageId !== liveReplyId) {
      setFollowed({ botId, userMessageId: liveId, assistantMessageId: liveReplyId });
    }
  } else if (sending) {
    // Its turn can finish before the send is answered (which also ends the
    // stream): follow the send itself, so its reply isn't dropped.
    if (followed?.botId !== botId || followed.userMessageId !== direct.userMessageId) {
      setFollowed({ botId, userMessageId: direct.userMessageId, assistantMessageId: null });
    }
  } else if (followed && (directLive || inCall || followed.botId !== botId)) {
    setFollowed(null);
  }

  const shownId = liveId ?? (followed?.botId === botId ? followed.userMessageId : null);
  const replyId = liveId ? liveReplyId : followed?.assistantMessageId;
  const prompt = useChatStore((s) => {
    const message = shownId ? s.bots[botId]?.messages.find((m) => m.id === shownId) : undefined;
    // The bubble says "Sent": another bot's message isn't the user's to have sent.
    return message && message.author?.entityType !== "bot" ? message.content : "";
  });
  const saved = useChatStore((s) => (shownId && !liveId
    ? s.bots[botId]?.messages.findLast((m) => m.role === "assistant"
      && (replyId ? m.id === replyId : m.replyToMessageId === shownId))?.content ?? ""
    : ""));

  // Opened while a reply is running: read its words so far, as the chat does.
  useEffect(() => {
    if (!botId || !userId || chatShown) return;
    let current = true;
    const recover = () => void runResumeScan({
      selectedBot: botId, selectedUser: userId, isAgent: isAgentBot, isCurrent: () => current,
      mappedMessages: useChatStore.getState().getBotState(botId).messages,
      unlockAndFollow: () => {}, followOnResume: false,
    });
    recover();
    const off = onAppResync(recover);
    return () => { current = false; off(); };
  }, [botId, userId, isAgentBot, chatShown]);

  const reply = useMemo<NewestReply | null>(() => {
    if (liveId) {
      return { userMessageId: liveId, userMessage: { content: prompt }, content: "", status: "streaming", arrivingFor: botId };
    }
    if (!shownId || !saved) {
      // No reply in the store: the send's own stream, if it is the one shown.
      if (shownId && direct?.userMessageId !== shownId) return null;
      return direct && sending ? { ...direct, status: "streaming" } : direct;
    }
    return { userMessageId: shownId, userMessage: { content: prompt }, content: saved, status: "idle" };
  }, [botId, shownId, liveId, direct, sending, saved, prompt]);
  return { reply, ownStream: direct };
}
