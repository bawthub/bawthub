"use client";

import { useMemo, useSyncExternalStore } from "react";
import type { UpstreamPhase } from "../unifiedEventTypes";

export interface LiveUpstreamStatus {
  botId: string;
  turnId: string;
  userMessageId: string;
  text: string;
  state: string;
  phase: Exclude<UpstreamPhase, "streaming">;
  since: number;
  model?: string | null;
  /** The model runs on the user's own server. */
  selfHosted?: boolean;
  transport?: string | null;
  fallbackTransport?: string | null;
  updatedAt: number;
}

interface StatusState {
  byTurnId: Record<string, LiveUpstreamStatus>;
}

let state: StatusState = { byTurnId: {} };
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): StatusState {
  return state;
}

export function getLiveUpstreamStatuses(): Record<string, LiveUpstreamStatus> {
  return state.byTurnId;
}

export function publishLiveUpstreamStatus(entry: LiveUpstreamStatus): void {
  const previous = state.byTurnId[entry.turnId];
  if (
    previous?.phase === entry.phase &&
    previous.state === entry.state &&
    previous.text === entry.text &&
    previous.since === entry.since &&
    previous.model === entry.model &&
    previous.updatedAt === entry.updatedAt
  ) return;
  state = {
    byTurnId: {
      ...state.byTurnId,
      [entry.turnId]: entry,
    },
  };
  emit();
}

export function clearLiveUpstreamStatus(turnId: string): void {
  if (!turnId || !state.byTurnId[turnId]) return;
  const next = { ...state.byTurnId };
  delete next[turnId];
  state = { byTurnId: next };
  emit();
}

export function clearBotLiveUpstreamStatus(botId: string): void {
  const next = Object.fromEntries(
    Object.entries(state.byTurnId).filter(([, entry]) => entry.botId !== botId),
  );
  if (Object.keys(next).length === Object.keys(state.byTurnId).length) return;
  state = { byTurnId: next };
  emit();
}

/** Select a phase only for a user message in the currently displayed pane. */
export function selectDisplayedLiveUpstreamStatus(
  statuses: Record<string, LiveUpstreamStatus>,
  botId: string,
  displayedMessageIds: ReadonlySet<string>,
  preferredMessageId?: string,
): LiveUpstreamStatus | null {
  let latest: LiveUpstreamStatus | null = null;
  for (const entry of Object.values(statuses)) {
    if (entry.botId !== botId || !displayedMessageIds.has(entry.userMessageId)) continue;
    if (preferredMessageId && entry.userMessageId !== preferredMessageId) continue;
    if (!latest || entry.updatedAt > latest.updatedAt) latest = entry;
  }
  return latest;
}

export function useDisplayedLiveUpstreamStatus(
  botId: string,
  displayedMessageIds: ReadonlySet<string>,
  preferredMessageId?: string,
): LiveUpstreamStatus | null {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo(() => selectDisplayedLiveUpstreamStatus(
    snapshot.byTurnId, botId, displayedMessageIds, preferredMessageId,
  ), [snapshot, botId, displayedMessageIds, preferredMessageId]);
}

/** The bot's newest live phase, for the reply that is streaming (TASK-3102).
 * `accept` limits it to some turns; pass a stable function. */
export function useLatestBotUpstreamStatus(
  botId: string | null | undefined, accept?: (turnId: string) => boolean,
): LiveUpstreamStatus | null {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo(() => {
    if (!botId) return null;
    let latest: LiveUpstreamStatus | null = null;
    for (const [turnId, entry] of Object.entries(snapshot.byTurnId)) {
      if (accept && !accept(turnId)) continue;
      if (entry.botId === botId && (!latest || entry.updatedAt > latest.updatedAt)) latest = entry;
    }
    return latest;
  }, [snapshot, botId, accept]);
}
