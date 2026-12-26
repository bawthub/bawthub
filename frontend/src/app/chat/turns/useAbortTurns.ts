/** Abort requests are commands, not terminal events. The authoritative
 * turn_complete path owns stream/partial/tool cleanup after persistence. */
import { useCallback } from "react";
import { notify } from "@/lib/notifications/notify";
import { useChatStore } from "../useChatStore";
import { isSideTurn, rowIsSide, useSideChats, type ChatLane } from "../sideChat/sideChatStore";
import { fetchTurnLogs, type TurnLogRecord } from "../turnLogs";
import { liveTurns } from "./liveTurns";
import { startingQueuedMessageIds, useStartingOrdinaryTurns } from "./startingQueuedTurns";
import { reportStopOutcome, requestTurnStop, type StopProvenance } from "./stopTurn";
import type { ActiveStream, ChatStreamContextValue } from "../stream/ChatStreamContext";

export interface UseAbortTurnsArgs {
  selectedBot: string;
  selectedUser: string;
  sessionId: string | null;
  /** TASK-3888: the chat being written to; Stop only ever ends its reply. */
  lane?: ChatLane;
  /** This page shows no conversation to match a turn against, so a turn the
   *  server lists as running is the one to stop; the newest if there are more. */
  anyThread?: boolean;
  chatStream: Pick<ChatStreamContextValue, "getStreamsForBot">;
  setComposerActionsOpen: (v: boolean) => void;
}

export interface AbortTurnsApi {
  abortTurn: (turnId: string, provenance?: StopProvenance) => Promise<boolean>;
  handleAbortTurn: (turnId: string) => Promise<void>;
  handlePopupAbortTurnClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  handleAbortAgent: (provenance?: StopProvenance) => Promise<void>;
}

export function useAbortTurns({
  selectedBot,
  selectedUser,
  sessionId,
  lane = "main",
  anyThread = false,
  chatStream,
  setComposerActionsOpen,
}: UseAbortTurnsArgs): AbortTurnsApi {
  const abortTurn = useCallback(async (turnId: string, provenance?: StopProvenance): Promise<boolean> => {
    const outcome = await requestTurnStop({ turnId, botId: selectedBot, source: "chat_stop", provenance });
    reportStopOutcome(outcome, { botId: selectedBot, turnId });
    return outcome.ok;
  }, [selectedBot]);

  const handleAbortTurn = useCallback(async (turnId: string) => {
    if (selectedBot) await abortTurn(turnId);
    // Do not discard the mapping or stop unrelated streams, even on success:
    // accepted cancellation can still be flushing partial text/files. Failed
    // requests must leave the live turn intact as well.
  }, [selectedBot, abortTurn]);

  const handlePopupAbortTurnClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      const turnId = event.currentTarget.dataset.turnId;
      if (!turnId) return;
      void handleAbortTurn(turnId);
      setComposerActionsOpen(false);
    },
    [handleAbortTurn, setComposerActionsOpen],
  );

  const handleAbortAgent = useCallback(async (provenance?: StopProvenance) => {
    if (!selectedBot) return;
    // Snapshot the visible scope BEFORE discovery. Never sweep bot-wide active
    // IDs: another thread (or a new turn started during this request) is not Stop's target.
    const store = useChatStore.getState();
    const bot = store.getBotState(selectedBot);
    const visibleIds = new Set(bot.messages.map((message) => message.id));
    const streams = chatStream.getStreamsForBot(selectedBot);
    const scopedStreamIds = new Set(streams.filter((stream) =>
      stream.userId === selectedUser && (stream.sessionId ?? null) === sessionId,
    ).map((stream) => stream.userMessageId));
    const otherStreamIds = new Set(streams.filter((stream) =>
      stream.userId !== selectedUser || (stream.sessionId ?? null) !== sessionId,
    ).map((stream) => stream.userMessageId));
    const live = new Map(liveTurns(selectedBot).map((turn) => [turn.turnId, turn]));
    // An accepted send whose turn hasn't started: only its receipt names the
    // turn (discovery skips reservations). One waiting behind a running turn
    // is left alone; its own Cancel ends that.
    const starting = useStartingOrdinaryTurns.getState().messages;
    const startingIds = [...startingQueuedMessageIds(starting, selectedBot, { isAgentBot: true, botBusy: live.size > 0 })]
      .filter((id) => visibleIds.has(id));
    startingIds.forEach((id) => scopedStreamIds.add(id));
    const belongsHere = (id: string, triggerId?: string): boolean => {
      if (store.turnCompletions[`${selectedBot}:${id}`]) return false;
      if (lane === "side") return isSideTurn(id);
      if (isSideTurn(id)) return false;
      const session = live.get(id)?.sessionId;
      const msgId = triggerId || live.get(id)?.userMessageId || bot.turnToMessageId[id];
      if (msgId && (otherStreamIds.has(msgId) || useSideChats.getState().sideMessages[msgId])) return false;
      if (session && sessionId !== null && session !== sessionId) return false;
      if (msgId && scopedStreamIds.has(msgId)) return true;
      // Queued/server-owned turns have no surviving HTTP stream pointer.
      // handleTurnStart seeds their per-message live projection instead; require
      // that projection AND a visible trigger, not merely historical visibility.
      const isProjectedLive = !!msgId && visibleIds.has(msgId) && (
        msgId === (bot.activeStreamMessageId ?? bot.lastStreamUserMsgId) ||
        bot.partialStartedAtByUserMsgId[msgId] != null
      );
      if (session) return session === sessionId || (sessionId === null && isProjectedLive);
      // Explicit threads can join legacy turns to their loaded messages. The
      // continuous view spans threads, so visibility alone is never sufficient.
      return sessionId !== null ? !!msgId && visibleIds.has(msgId) : isProjectedLive;
    };
    const turnIds = new Set([...live.keys()].filter((id) => belongsHere(id)));
    for (const messageId of startingIds) {
      const turnId = starting[messageId].turnId;
      if (turnId && belongsHere(turnId, messageId)) turnIds.add(turnId);
    }
    // Discovery is best effort; a failed read still stops the known, scoped turns.
    const params = new URLSearchParams({ bot_id: selectedBot, limit: "100", active_only: "true" });
    if (selectedUser) params.set("user_id", selectedUser);
    const running = (await fetchTurnLogs(params) ?? []).filter((turn): turn is TurnLogRecord & { id: string } =>
      !!turn.id && rowIsSide(turn) === (lane === "side") && !store.turnCompletions[`${selectedBot}:${turn.id}`]);
    for (const turn of running) {
      if (lane === "side" || belongsHere(turn.id, turn.trigger_message_id ?? undefined)) turnIds.add(turn.id);
    }
    if (!turnIds.size && anyThread && running.length) {
      turnIds.add(running.reduce((a, b) => ((b.created_at ?? "") > (a.created_at ?? "") ? b : a)).id);
    }
    if (!turnIds.size) {
      notify.warning("No running turn could be identified in this conversation. Nothing was stopped; please retry once the turn connects.", {
        source: "chat", dedupeKey: `chat-stop-discovery:${selectedBot}:${sessionId}`,
      });
      return;
    }
    await Promise.allSettled([...turnIds].map((turnId) => abortTurn(turnId, provenance)));
  }, [selectedBot, selectedUser, sessionId, lane, anyThread, chatStream, abortTurn]);

  return { abortTurn, handleAbortTurn, handlePopupAbortTurnClick, handleAbortAgent };
}

const noop = () => {};

/** Stop for a page that has the composer but not the chat (avatar, Relay): an
 * agent's turn is ended on the server; a plain bot's reply is its stream.
 * Such a page shows no thread of its own, so Stop means the bot's newest
 * running reply, in whichever thread that was sent. */
export function useStopReply({ isAgentBot, chatStream, selectedBot, selectedUser }: Pick<UseAbortTurnsArgs, "selectedBot" | "selectedUser"> & {
  isAgentBot: boolean;
  chatStream: Pick<ChatStreamContextValue, "getStreamsForBot" | "cancelStream">;
}): (provenance?: StopProvenance) => Promise<void> {
  const newest = chatStream.getStreamsForBot(selectedBot)
    .filter((stream) => stream.userId === selectedUser && (stream.status === "streaming" || stream.status === "admitting")
      && !useSideChats.getState().sideMessages[stream.userMessageId])
    .reduce<ActiveStream | null>((a, b) => (a && a.startedAt >= b.startedAt ? a : b), null);
  const { handleAbortAgent } = useAbortTurns({
    selectedBot, selectedUser, sessionId: newest?.sessionId ?? null, anyThread: !newest, chatStream, setComposerActionsOpen: noop,
  });
  return useCallback(async (provenance?: StopProvenance) => {
    if (isAgentBot) await handleAbortAgent(provenance);
    else chatStream.cancelStream(selectedBot);
  }, [isAgentBot, handleAbortAgent, chatStream, selectedBot]);
}
