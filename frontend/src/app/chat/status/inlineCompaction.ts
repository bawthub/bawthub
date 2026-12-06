import { create } from "zustand";
import type { TurnCompleteEvent, UpstreamPhase } from "../unifiedEventTypes";
import { useExternalTurnRegistry, type ExternalTurn } from "../threads/externalTurnRegistry";
import { clearBotLiveUpstreamStatus, clearLiveUpstreamStatus } from "./liveUpstreamStatus";

interface Compaction {
  botId: string;
  turnId: string;
  userMessageId: string | null;
  sessionId: string | null;
  state: "compacting" | "pending" | "success" | "failed";
  startedAt: number;
}

type Compactions = Record<string, Compaction>;
export const useInlineCompactions = create<{ entries: Compactions }>(() => ({ entries: {} }));

// Streaming removes the existing visible phase entry. Retain an ordering fence
// even across that removal so a replay cannot bring the spinner back.
const phaseClocks = new Map<string, number>();
const maxTurns = 500;
const turnKey = (botId: string, turnId: string) => `${botId}:${turnId}`;

function save(key: string, entry: Compaction | null): void {
  useInlineCompactions.setState(({ entries }) => {
    if (!entry && !entries[key]) return { entries };
    const next = { ...entries };
    if (entry) next[key] = entry;
    else delete next[key];
    if (Object.keys(next).length > maxTurns) delete next[Object.keys(next)[0]];
    return { entries: next };
  });
}

function externalTurn(botId: string, turnId: string) {
  return Object.values(useExternalTurnRegistry.getState().turnsByThread)
    .flat().find((turn) => turn.botId === botId && turn.turnId === turnId);
}

export function observeCompactionPhase(
  botId: string, turnId: string, phase: UpstreamPhase, ts: number, triggerId?: string | null,
  outcome?: "success" | "failed" | null,
): void {
  const key = turnKey(botId, turnId);
  const entry = useInlineCompactions.getState().entries[key];
  const previous = phaseClocks.get(key);
  if (previous != null && (ts < previous || (ts === previous && phase === "compacting"))) return;
  phaseClocks.delete(key);
  phaseClocks.set(key, ts);
  if (phaseClocks.size > maxTurns) phaseClocks.delete(phaseClocks.keys().next().value!);

  if (phase !== "compacting") {
    // The bridge reports the outcome on the phase that ends the compaction, so
    // a mid-turn auto-compaction settles now. Without it (older bridge, or a
    // missed event) the entry waits as "pending" for turn_complete to reconcile.
    if (entry?.state === "compacting" || entry?.state === "pending") {
      if (outcome === "success" || outcome === "failed") save(key, { ...entry, state: outcome });
      else if (entry.state === "compacting") save(key, { ...entry, state: "pending" });
    }
    return;
  }
  const external = externalTurn(botId, turnId);
  const userMessageId = external?.triggerMessageId ?? entry?.userMessageId ?? triggerId ?? null;
  const sessionId = external?.sessionId ?? entry?.sessionId ?? null;
  if (entry?.state === "compacting" && userMessageId === entry.userMessageId && sessionId === entry.sessionId) return;
  save(key, { botId, turnId, sessionId, userMessageId, state: "compacting", startedAt: ts });
}

export function completeUpstreamPhase(event: TurnCompleteEvent, usage: unknown): void {
  clearLiveUpstreamStatus(event.turn_id);
  const key = turnKey(event.bot_id, event.turn_id);
  const entry = useInlineCompactions.getState().entries[key];
  if (!entry || entry.state === "success" || entry.state === "failed") return;
  const external = externalTurn(entry.botId, entry.turnId);
  const sessionId = external?.sessionId ?? entry.sessionId;
  const result = usage as { context_action?: unknown; context_action_outcome?: unknown } | null | undefined;
  const outcome = result?.context_action === "compact" ? result.context_action_outcome : null;
  if (event.status === "cancelled" || event.status === "timeout" || event.end_reason === "aborted" ||
      (outcome !== "failed" && !(outcome === "success" && event.status === "completed")) ||
      (sessionId && event.session_id && sessionId !== event.session_id)) {
    save(key, null);
    return;
  }
  // The bridge's optional counts are read from the latest session boundary,
  // not a boundary identified by this turn. Do not project those or the turn cost.
  save(key, { ...entry, state: outcome, sessionId: event.session_id ?? sessionId,
    userMessageId: external?.triggerMessageId ?? entry.userMessageId });
}

export function getUnsettledCompactions(): Compaction[] {
  return Object.values(useInlineCompactions.getState().entries)
    .filter(({ state }) => state === "compacting" || state === "pending");
}

export function resetUpstreamPhase(botId: string): void {
  clearBotLiveUpstreamStatus(botId);
  useInlineCompactions.setState(({ entries }) => ({ entries: Object.fromEntries(
    Object.entries(entries).filter(([key, entry]) => {
      if (entry.botId !== botId) return true;
      if (phaseClocks.has(key)) phaseClocks.set(key, Infinity);
      return false;
    }),
  ) }));
}

export function selectInlineCompaction(
  entries: Compactions, threads: Record<string, ExternalTurn[]>, botId: string,
  sessionId: string | null, visibleUserIds: ReadonlySet<string>, latestUserId: string | undefined,
): Compaction | null {
  let latest: Compaction | null = null;
  for (const entry of Object.values(entries)) {
    if (entry.botId !== botId) continue;
    const external = Object.values(threads).flat().find((turn) => turn.botId === botId && turn.turnId === entry.turnId);
    const anchor = external?.triggerMessageId ?? entry.userMessageId;
    // A bot-scoped message bucket may still contain the previous thread's rows.
    // Explicit panes require an exact session match in addition to the trigger.
    if (!anchor || !visibleUserIds.has(anchor) || (sessionId !== null && sessionId !== (external?.sessionId ?? entry.sessionId))) continue;
    if ((entry.state === "success" || entry.state === "failed") && anchor !== latestUserId) continue;
    if (!latest || entry.startedAt > latest.startedAt) latest = entry;
  }
  return latest;
}
