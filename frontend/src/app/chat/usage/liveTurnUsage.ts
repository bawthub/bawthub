"use client";

import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import type { Message, TokenUsage } from "../messageTypes";
import { normalizePersistedUsage } from "../history/normalize";
import { isMeasuredContext } from "./contextUsage";
import { hasContextEnrichment } from "./contextBreakdown";
import { selectComposerUsage, type ComposerUsage } from "./composerUsage";

export interface LiveTurnUsage {
  botId: string;
  turnId: string;
  userMessageId: string | null;
  model: string | null;
  usage: TokenUsage;
  updatedAt: number;
  /** Retained until history catches up; milliseconds, same clock as updatedAt. */
  completedAt?: number;
}

interface LiveUsageState {
  byTurnId: Record<string, LiveTurnUsage>;
}

let state: LiveUsageState = { byTurnId: {} };
const completedTurnIds = new Set<string>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): LiveUsageState {
  return state;
}

function sameUsage(left: TokenUsage, right: TokenUsage): boolean {
  return (
    left.input_tokens === right.input_tokens &&
    left.cache_read_tokens === right.cache_read_tokens &&
    left.cache_creation_tokens === right.cache_creation_tokens &&
    left.output_tokens === right.output_tokens &&
    left.resident_tokens === right.resident_tokens &&
    left.context_window === right.context_window &&
    left.auto_compact_threshold === right.auto_compact_threshold &&
    left.total_cost_usd === right.total_cost_usd &&
    left.usage_status === right.usage_status &&
    left.resident_source === right.resident_source &&
    left.context_breakdown === right.context_breakdown &&
    left.context_breakdown_status === right.context_breakdown_status &&
    left.turn_request_totals?.requests === right.turn_request_totals?.requests &&
    left.turn_request_totals?.input_tokens === right.turn_request_totals?.input_tokens &&
    left.turn_request_totals?.cache_read_tokens === right.turn_request_totals?.cache_read_tokens
  );
}

export function publishLiveTurnUsage(entry: LiveTurnUsage): void {
  if (!entry.turnId || !entry.botId) return;
  const previous = state.byTurnId[entry.turnId];
  if (completedTurnIds.has(entry.turnId)) {
    // The CLI's /context arrives after ASSISTANT_DONE. Accept exactly that
    // missing enrichment (a breakdown, or the reason it failed) for a known
    // completed turn, not delayed partials or old-session frames after reset.
    // Its identity and user anchor stay put.
    if (!previous?.completedAt || previous.botId !== entry.botId ||
        hasContextEnrichment(previous.usage) ||
        entry.usage.usage_status !== "final" ||
        !hasContextEnrichment(entry.usage) ||
        entry.updatedAt < previous.updatedAt) return;
    entry = { ...entry, userMessageId: previous.userMessageId, model: previous.model ?? entry.model,
      completedAt: previous.completedAt };
  }
  // Both HTTP and unified SSE deliver the same snapshots. Arrival order is not
  // measurement order, and placeholders must not demote a provider measurement.
  if (previous && (entry.updatedAt < previous.updatedAt ||
      (isMeasuredContext(previous.usage) && !isMeasuredContext(entry.usage)))) return;
  if (
    previous &&
    previous.updatedAt === entry.updatedAt &&
    previous.botId === entry.botId &&
    previous.userMessageId === entry.userMessageId &&
    previous.model === entry.model &&
    sameUsage(previous.usage, entry.usage)
  ) {
    return;
  }
  state = {
    byTurnId: {
      ...state.byTurnId,
      [entry.turnId]: entry,
    },
  };
  emit();
}

/** Reconnect checkpoints fill a missing snapshot only. The DB read has no
 * measurement timestamp, so it must never overwrite a newer SSE/HTTP frame. */
export function hydrateLiveTurnUsage(entry: LiveTurnUsage): void {
  if (state.byTurnId[entry.turnId]) return;
  publishLiveTurnUsage(entry);
}

function rememberCompleted(turnId: string): void {
  completedTurnIds.add(turnId);
  if (completedTurnIds.size > 500) completedTurnIds.delete(completedTurnIds.values().next().value!);
}

/** Terminal is not 'forget usage'. Keep the last measurement during the
 * async commit/history handoff; only a missing post-DONE /context read can
 * enrich it later, never a delayed partial measurement. `usage` is the raw
 * wire record: a turn that failed early carries metadata without token counts. */
export function completeLiveTurnUsage(entry: {
  turnId: string; botId: string; userMessageId?: string; model?: string | null;
  usage?: unknown; completedAt: number;
}): void {
  if (!entry.turnId || completedTurnIds.has(entry.turnId)) return;
  const previous = state.byTurnId[entry.turnId];
  rememberCompleted(entry.turnId);
  const final = normalizePersistedUsage(entry.usage);
  const usage = final && (!previous || !isMeasuredContext(previous.usage) || isMeasuredContext(final))
    ? final : previous?.usage;
  if (!usage) return;
  const byTurnId = { ...state.byTurnId, [entry.turnId]: {
    botId: entry.botId, turnId: entry.turnId,
    userMessageId: entry.userMessageId ?? previous?.userMessageId ?? null,
    model: entry.model ?? previous?.model ?? null, usage,
    updatedAt: entry.completedAt, completedAt: entry.completedAt,
  } };
  // Bound the handoff cache without evicting in-flight turns.
  const completed = Object.values(byTurnId).filter((e) => e.completedAt != null)
    .sort((a, b) => b.completedAt! - a.completedAt!);
  for (const old of completed.slice(100)) delete byTurnId[old.turnId];
  state = { byTurnId };
  emit();
}

/** A reset invalidates the previous session, including delayed live frames. */
export function clearBotLiveTurnUsage(botId: string): void {
  const byTurnId = { ...state.byTurnId };
  for (const entry of Object.values(byTurnId)) {
    if (entry.botId !== botId) continue;
    rememberCompleted(entry.turnId);
    delete byTurnId[entry.turnId];
  }
  state = { byTurnId };
  emit();
}

export function useLiveTurnUsageForMessage(
  botId: string,
  userMessageId: string | undefined,
): LiveTurnUsage | null {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo(() => {
    if (!userMessageId) return null;
    let latest: LiveTurnUsage | null = null;
    for (const entry of Object.values(snapshot.byTurnId)) {
      if (entry.botId !== botId || entry.userMessageId !== userMessageId) continue;
      if (!latest || entry.updatedAt > latest.updatedAt) latest = entry;
    }
    return latest;
  }, [botId, snapshot, userMessageId]);
}

/** Context size a mockup's composer shows (TASK-3876); real chats never set it. */
export const SampleUsageContext = createContext<ComposerUsage | null>(null);

export function useComposerUsage(botId: string, messages: readonly Message[]) {
  const sample = useContext(SampleUsageContext);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo(() => sample ?? selectComposerUsage(botId, messages, Object.values(snapshot.byTurnId)),
    [sample, botId, messages, snapshot]);
}
