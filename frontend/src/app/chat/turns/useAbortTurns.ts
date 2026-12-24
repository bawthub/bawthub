/** Abort requests are commands, not terminal events. The authoritative
 * turn_complete path owns stream/partial/tool cleanup after persistence. */
import { useCallback } from "react";
import { notify } from "../../notifications/notify";
import { useChatStore } from "../useChatStore";
import { isSideTurn, rowIsSide, useSideChats, type ChatLane } from "../sideChat/sideChatStore";
import { fetchTurnLogs } from "../turnLogs";
import { liveTurns } from "./liveTurns";
import { reportStopOutcome, requestTurnStop, type StopProvenance } from "./stopTurn";
import type { ChatStreamContextValue } from "../stream/ChatStreamContext";

export interface UseAbortTurnsArgs {
  selectedBot: string;
  selectedUser: string;
  sessionId: string | null;
  /** TASK-3888: the chat being written to; Stop only ever ends its reply. */
  lane?: ChatLane;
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
    // Discovery is best effort; a failed read still stops the known, scoped turns.
    const params = new URLSearchParams({ bot_id: selectedBot, limit: "100", active_only: "true" });
    if (selectedUser) params.set("user_id", selectedUser);
    for (const turn of await fetchTurnLogs(params) ?? []) {
      if (!turn.id || rowIsSide(turn) !== (lane === "side")) continue;
      if (lane === "side" ? !store.turnCompletions[`${selectedBot}:${turn.id}`]
        : belongsHere(turn.id, turn.trigger_message_id ?? undefined)) turnIds.add(turn.id);
    }
    if (!turnIds.size) {
      notify.warning("No running turn could be identified in this conversation. Nothing was stopped; please retry once the turn connects.", {
        source: "chat", dedupeKey: `chat-stop-discovery:${selectedBot}:${sessionId}`,
      });
      return;
    }
    await Promise.allSettled([...turnIds].map((turnId) => abortTurn(turnId, provenance)));
  }, [selectedBot, selectedUser, sessionId, lane, chatStream, abortTurn]);

  return { abortTurn, handleAbortTurn, handlePopupAbortTurnClick, handleAbortAgent };
}
