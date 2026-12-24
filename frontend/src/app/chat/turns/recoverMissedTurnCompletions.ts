import { useChatStore } from "../useChatStore";
import { clearLiveUpstreamStatus, getLiveUpstreamStatuses, type LiveUpstreamStatus } from "../status/liveUpstreamStatus";
import { clearLiveReasoning } from "../reasoning/liveReasoningFeed";
import { fetchTurnLog, terminalTurnStatus, turnLogToCompletion, type TurnLogRecord } from "../turnLogs";
import { liveTurns } from "./liveTurns";
import { handleTurnComplete } from "../useUnifiedEventStream";
import { AGENT_TOOL_NAMES } from "../agentDock/useAgentDock";

/** A sleeping tab can lose both the turn marker and its terminal event while
 * retaining a pending Agent card. Keep those exact turns in reconciliation. */
export function getPendingAgentTurns(): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const [botId, bot] of Object.entries(useChatStore.getState().bots)) {
    const turnIds = new Set(Object.values(bot.activityByMessageId).flat()
      .filter((call) => AGENT_TOOL_NAMES.has(call.name) && call.status === "pending" && call.turnId)
      .map((call) => call.turnId));
    if (turnIds.size) result[botId] = [...turnIds];
  }
  return result;
}

/** Reuse the store's terminal-call normalization, scoped to the proved turn.
 * Never infer a child outcome or stop a detached agent whose parent returned. */
function retirePendingAgentCalls(botId: string, turnId: string): void {
  const store = useChatStore.getState();
  const activity = store.getBotState(botId).activityByMessageId;
  const pending = Object.fromEntries(Object.entries(activity)
    .map(([id, calls]) => [id, calls.filter((call) => call.turnId === turnId &&
      call.status === "pending" && AGENT_TOOL_NAMES.has(call.name))] as const)
    .filter(([, calls]) => calls.length));
  if (Object.keys(pending).length) store.mergeActivity(botId, pending);
}

/** Finish a turn from its saved row, as if its turn_complete had arrived. Does
 * nothing unless the row proves the turn ended; a repeat is ignored. */
function settleFromRow(botId: string, row: TurnLogRecord, known?: Parameters<typeof turnLogToCompletion>[2]): void {
  const completion = turnLogToCompletion(row, botId, known);
  if (completion) handleTurnComplete(completion);
}

/** Finish the turns of HTTP streams that ended here, from rows already read.
 * Never infer completion from a missing row or from another turn on this bot.
 * `streamSessions` maps each stream's user message to its session. */
export function settleStreamTurns(
  botId: string,
  userId: string,
  streamSessions: ReadonlyMap<string, string | null | undefined>,
  rows: readonly TurnLogRecord[],
): void {
  for (const row of rows) {
    const trigger = row.trigger_message_id;
    if (!row.id || !trigger || !streamSessions.has(trigger) || !terminalTurnStatus(row)) continue;
    if (useChatStore.getState().turnCompletions[`${botId}:${row.id}`]) continue;
    useChatStore.getState().setTurnMessageMapping(botId, row.id, trigger);
    settleFromRow(botId, row, { userId, sessionId: streamSessions.get(trigger) });
  }
}

/** Recover only proved terminal turns. A turn missing from the running list
 * is not proof that it ended, and the list cannot finalize the pane's pending
 * turn, HTTP transport, tool cards, and partial text by itself. Include phase-only
 * turns: a missed completion or late phase event can leave "Thinking" ticking
 * after the active-turn marker has already been retired. */
export async function recoverMissedTurnCompletions(
  snapshot: Record<string, string[]>,
  phaseSnapshot: Record<string, LiveUpstreamStatus> = getLiveUpstreamStatuses(),
): Promise<void> {
  const candidates = new Map<string, string>();
  const agentSnapshot = getPendingAgentTurns();
  for (const source of [snapshot, agentSnapshot]) {
    for (const [botId, turnIds] of Object.entries(source)) {
      for (const turnId of turnIds) candidates.set(turnId, botId);
    }
  }
  for (const [turnId, phase] of Object.entries(phaseSnapshot)) {
    if (!candidates.has(turnId)) candidates.set(turnId, phase.botId);
  }
  await Promise.all(Array.from(candidates, async ([turnId, botId]) => {
    try {
      const turn = await fetchTurnLog(turnId);
      if (turn?.id !== turnId || turn.bot_id !== botId || !terminalTurnStatus(turn)) return;
      const store = useChatStore.getState();
      const tracked = store.activeTurnsByBot[botId]?.includes(turnId);
      const phase = getLiveUpstreamStatuses()[turnId];
      if (store.turnCompletions[`${botId}:${turnId}`]) {
        // A phase can predate this fix (or arrive between completion and a
        // reconnect). The exact terminal row proves it is safe to retire.
        if (phase?.botId === botId && phaseSnapshot[turnId]) {
          clearLiveUpstreamStatus(turnId);
          clearLiveReasoning(botId, turnId);
        }
        retirePendingAgentCalls(botId, turnId);
        return;
      }
      const pendingAgent = agentSnapshot[botId]?.includes(turnId) &&
        getPendingAgentTurns()[botId]?.includes(turnId);
      if (!tracked && !pendingAgent && (phase?.botId !== botId || !phaseSnapshot[turnId])) return;
      settleFromRow(botId, turn, liveTurns(botId).find((live) => live.turnId === turnId));
      retirePendingAgentCalls(botId, turnId);
    } catch {
      // Preserve the active turn or phase when the exact terminal record is unavailable.
    }
  }));
}
