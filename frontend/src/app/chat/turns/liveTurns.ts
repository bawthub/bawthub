/**
 * The turns this window knows are running, as the chat reads them.
 *
 * The record itself is `activeTurnsByBot` plus `liveTurnInfo` in the chat
 * store: turn_start and the turn-log reads add to it, turn_complete (live or
 * recovered from the turn's saved row) removes from it, and nothing else keeps
 * its own list. A pane shows the ones that belong to the thread it displays.
 */
import { useShallow } from "zustand/react/shallow";
import { noteTurnLane } from "../sideChat/sideChatStore";
import { threadShowsSession } from "../threads/privateSessions";
import type { RunningTurnRow, TurnLogRecord } from "../turnLogs";
import { useChatStore, type LiveTurnInfo } from "../useChatStore";
import { useQueuedSteers } from "./queuedSteers";
import { startingQueuedMessageIds, useStartingOrdinaryTurns, type StartingTurn } from "./startingQueuedTurns";

type LiveTurnState = Pick<ReturnType<typeof useChatStore.getState>, "activeTurnsByBot" | "liveTurnInfo">;

export interface LiveTurn extends LiveTurnInfo {
  turnId: string;
}

/** Every running turn of a bot, oldest first, whichever thread it is in. */
export function liveTurns(botId: string, state: LiveTurnState = useChatStore.getState()): LiveTurn[] {
  return (state.activeTurnsByBot[botId] ?? []).map((turnId) => ({
    turnId,
    ...(state.liveTurnInfo[turnId] ?? { sessionId: null, userMessageId: null, assistantMessageId: null }),
  }));
}

/** The one rule for "is this bot busy": a running turn on record, a reply this
 *  window is receiving itself (`streamingBotIds` of the chat stream), or an
 *  accepted message whose turn is about to start (`useStartingOrdinaryTurns`).
 *  One held by the system or waiting to retry isn't about to start. */
export function isBotBusy(
  botId: string, streamingBotIds: ReadonlySet<string>, activeTurnsByBot: LiveTurnState["activeTurnsByBot"],
  starting: Record<string, StartingTurn>,
): boolean {
  return streamingBotIds.has(botId) || (activeTurnsByBot[botId]?.length ?? 0) > 0
    || startingQueuedMessageIds(starting, botId, { isAgentBot: true, botBusy: false }).size > 0;
}

/** Turn id → the user message it answers, for the turns this thread shows. No
 *  thread is the continuous chat, which shows all but the private ones; a turn
 *  whose session is unknown can't be ruled out, so it shows too. */
export function liveTurnMessages(
  botId: string, threadId: string | null, state: LiveTurnState = useChatStore.getState(),
): Map<string, string> {
  const shown = new Map<string, string>();
  for (const turn of liveTurns(botId, state)) {
    if (!threadShowsSession(threadId, turn.sessionId)) continue;
    if (turn.userMessageId) shown.set(turn.turnId, turn.userMessageId);
  }
  return shown;
}

/** `liveTurnMessages` for render: the same Map until its contents change. */
export function useLiveTurnMessages(botId: string, threadId: string | null): Map<string, string> {
  return useChatStore(useShallow((state) => liveTurnMessages(botId, threadId, state)));
}

/** Record a turn whose saved row says it is still running. Its turn_complete,
 *  or the next reconnect's read of that row, ends it. */
export function trackRunningTurn(botId: string, turn: TurnLogRecord & { id: string }, userMessageId: string | null): void {
  noteTurnLane({ ...turn, turn_id: turn.id });
  const store = useChatStore.getState();
  store.addActiveTurn(botId, turn.id, {
    sessionId: turn.session_id, userMessageId, assistantMessageId: turn.assistant_message_id,
  });
  if (userMessageId) {
    store.setTurnMessageMapping(botId, turn.id, userMessageId);
    useStartingOrdinaryTurns.getState().end(userMessageId); // as turn_start does
  }
  // TASK-5042: a page opened after they were sent never saw their "queued" events.
  for (const steer of turn.waiting_steers ?? []) {
    useQueuedSteers.getState().lifecycle({
      ...steer, bot_id: botId, user_id: turn.user_id ?? "", turn_id: turn.id, state: "queued", user_authored: true,
    });
  }
}

/** Record every turn the server listed as running, whichever bot it is on. A
 *  turn that ended while the list was being read stays ended. A hidden prompt
 *  is left out: no pane may show it. */
export function trackRunningTurns(rows: readonly RunningTurnRow[]): void {
  for (const row of rows) {
    if (useChatStore.getState().turnCompletions[`${row.bot_id}:${row.id}`]) continue;
    trackRunningTurn(row.bot_id, row, row.trigger_hidden ? null : row.trigger_message_id || null);
  }
}
