import { useChatStore } from "./useChatStore";
import { cleanupCompletedTurnProjection, resetBotInFlightProjection } from "./turnLifecycleCleanup";
import { clearBotLiveTurnUsage } from "./usage/liveTurnUsage";
import { clearBotLiveUpstreamStatus } from "./status/liveUpstreamStatus";
import { isSideTurn } from "./sideChat/sideChatStore";
import { isBareNewConversationCommand } from "./stream/newConversationCommand";
import { liveTurns } from "./turns/liveTurns";
import type { SessionResetEvent } from "./unifiedEventTypes";
import { emitAppEvent } from "@/lib/appEvents";

/** TASK-3013: how long the /new turn's own reply gets to replace its typing
 *  row before the reset clears a turn that never completed. */
export const SESSION_RESET_SETTLE_MS = 2000;

/** What `app:session-reset` listeners receive. */
export interface SessionResetDetail extends SessionResetEvent {
  /** Set when a live turn carries on in the new session (TASK-3955): only
   *  these turns ended with the old one. Absent: the reset ended them all. */
  endedTurnIds?: string[];
}

function clearAfterSessionReset(botId: string): void {
  resetBotInFlightProjection(botId);
  useChatStore.getState().clearActiveTurns(botId);
}

function sessionOfTurn(botId: string, turnId: string): string | null {
  return liveTurns(botId).find((turn) => turn.turnId === turnId)?.sessionId ?? null;
}

function isBareNewTurn(botId: string, turnId: string): boolean {
  const bot = useChatStore.getState().getBotState(botId);
  const promptId = bot.turnToMessageId[turnId];
  const prompt = promptId ? bot.messages.find((message) => message.id === promptId) : undefined;
  return !!prompt && isBareNewConversationCommand(prompt.content);
}

/**
 * TASK-3955: an automatic fresh start and `/new <message>` publish the reset
 * from inside the turn that answers in the new session, after its turn_start.
 * So the newest Main turn carries on unless it is a bare /new. Returns the
 * turns the reset did end, or null when no turn carries on.
 */
function turnsEndedByReset(botId: string, live: readonly string[]): string[] | null {
  const main = live.filter((turnId) => !isSideTurn(turnId));
  const newest = main.at(-1);
  if (!newest || isBareNewTurn(botId, newest)) return null;
  const session = sessionOfTurn(botId, newest);
  return main.filter((turnId) => {
    if (turnId === newest) return false;
    if (isBareNewTurn(botId, turnId)) return true;
    const other = sessionOfTurn(botId, turnId);
    return !!session && !!other && other !== session;
  });
}

function clearEndedTurn(botId: string, turnId: string): void {
  const store = useChatStore.getState();
  if (!store.activeTurnsByBot[botId]?.includes(turnId)) return;
  store.removeActiveTurn(botId, turnId);
  store.clearLiveChangedFiles(botId, turnId);
  cleanupCompletedTurnProjection(botId, turnId, undefined);
}

export function handleSessionReset(event: SessionResetEvent): void {
  clearBotLiveUpstreamStatus(event.bot_id);
  clearBotLiveTurnUsage(event.bot_id);
  // The broadcast is a state signal, not a chat reply. Queued /new clears its
  // HTTP stream before this arrives; rendering event.text as an assistant row
  // would duplicate the reset acknowledgment delivered by the turn itself.
  // TASK-3013: that acknowledgment lands a few hundred ms after this event.
  // Clearing the live turn now drops its typing row first and the transcript
  // jumps twice, so with a turn still live, leave it to the turn's own
  // completion and only clear what is still left afterwards.
  // A turn started after the reset is left alone.
  const live = useChatStore.getState().activeTurnsByBot[event.bot_id] ?? [];
  const ended = turnsEndedByReset(event.bot_id, live);
  if (ended) {
    if (ended.length > 0) {
      setTimeout(() => {
        for (const turnId of ended) clearEndedTurn(event.bot_id, turnId);
      }, SESSION_RESET_SETTLE_MS);
    }
  } else if (live.length > 0) {
    setTimeout(() => {
      const now = useChatStore.getState().activeTurnsByBot[event.bot_id] ?? [];
      if (now.every((turnId) => live.includes(turnId))) clearAfterSessionReset(event.bot_id);
    }, SESSION_RESET_SETTLE_MS);
  } else {
    clearAfterSessionReset(event.bot_id);
  }
  const detail: SessionResetDetail = ended ? { ...event, endedTurnIds: ended } : event;
  emitAppEvent("app:session-reset", detail);
}
