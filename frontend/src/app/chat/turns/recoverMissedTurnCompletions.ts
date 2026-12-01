import { useChatStore } from "../useChatStore";
import { clearLiveUpstreamStatus, getLiveUpstreamStatuses, type LiveUpstreamStatus } from "../status/liveUpstreamStatus";
import { clearLiveReasoning } from "../reasoning/liveReasoningFeed";
import { useExternalTurnRegistry } from "../threads/externalTurnRegistry";
import { terminalTurnStatus } from "../turnLogs";
import { handleTurnComplete } from "../useUnifiedEventStream";
import { AGENT_TOOL_NAMES } from "../agentDock/useAgentDock";
import { getUnsettledCompactions } from "../status/inlineCompaction";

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

interface RecoveredTurn {
  id?: string;
  bot_id?: string;
  user_id?: string;
  status?: string;
  ended_at?: string | null;
  assistant_message_id?: string | null;
  session_id?: string | null;
  error_text?: string | null;
  end_reason?: string | null;
  token_usage?: unknown;
}

/** Recover only proved terminal turns. /active-bots is bot-scoped, so it cannot
 * tell us which of two concurrent turns ended, nor finalize the pane's pending
 * turn, HTTP transport, tool cards, and partial text by itself. Include phase-only
 * turns: a missed completion or late phase event can leave "Thinking" ticking
 * after the active-turn marker has already been retired. */
export async function recoverMissedTurnCompletions(
  snapshot: Record<string, string[]>,
  phaseSnapshot: Record<string, LiveUpstreamStatus> = getLiveUpstreamStatuses(),
): Promise<void> {
  const candidates = new Map<string, string>();
  const agentSnapshot = getPendingAgentTurns();
  const compactionSnapshot = new Map(getUnsettledCompactions().map((entry) => [entry.turnId, entry.botId]));
  for (const [turnId, botId] of compactionSnapshot) candidates.set(turnId, botId);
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
      const response = await fetch(`/api/chat/turn-logs/${encodeURIComponent(turnId)}`, { cache: "no-store" });
      if (!response.ok) return;
      const turn = await response.json() as RecoveredTurn;
      if (turn.id !== turnId || turn.bot_id !== botId) return;
      const status = terminalTurnStatus(turn);
      if (!status) return;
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
      const pendingCompaction = compactionSnapshot.get(turnId) === botId &&
        getUnsettledCompactions().some((entry) => entry.botId === botId && entry.turnId === turnId);
      if (!tracked && !pendingAgent && !pendingCompaction && (phase?.botId !== botId || !phaseSnapshot[turnId])) return;
      const external = Object.values(useExternalTurnRegistry.getState().turnsByThread)
        .flat().find((entry) => entry.botId === botId && entry.turnId === turnId);
      handleTurnComplete({
        _type: "turn_complete",
        bot_id: botId,
        turn_id: turnId,
        user_id: turn.user_id ?? "",
        status,
        session_id: external?.sessionId ?? turn.session_id ?? null,
        assistant_message_id: external?.assistantMessageId ?? turn.assistant_message_id ?? null,
        error_text: turn.error_text,
        end_reason: turn.end_reason,
        ts: turn.ended_at ? Date.parse(turn.ended_at) / 1000 : Date.now() / 1000,
      }, turn.token_usage); // Only the inline compaction result; leave reply grafting unchanged.
      retirePendingAgentCalls(botId, turnId);
    } catch {
      // Preserve the active turn or phase when the exact terminal record is unavailable.
    }
  }));
}
