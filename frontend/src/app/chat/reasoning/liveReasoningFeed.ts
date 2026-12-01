import { useSyncExternalStore } from "react";
import { updateReasoningBurstSnapshot } from "./reasoningBursts";

export interface LiveReasoningEntry {
  botId: string;
  userMessageId: string;
  turnId: string;
  reasoning: string;
  updatedAt: number;
  reasoningBreakOffsets: number[];
}

type Feed = Record<string, LiveReasoningEntry>;

let feed: Feed = {};
const listeners = new Set<() => void>();

function key(botId: string, turnId: string): string {
  return `${botId}:${turnId}`;
}

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getLiveReasoningFeed(): Feed {
  return feed;
}

export function publishLiveReasoning(
  entry: Omit<LiveReasoningEntry, "reasoningBreakOffsets">,
): void {
  const entryKey = key(entry.botId, entry.turnId);
  const previous = feed[entryKey];
  if (
    previous?.reasoning === entry.reasoning &&
    previous.updatedAt === entry.updatedAt &&
    previous.userMessageId === entry.userMessageId
  ) {
    return;
  }
  const snapshot = updateReasoningBurstSnapshot(
    previous
      ? {
          userMessageId: previous.userMessageId,
          reasoning: previous.reasoning,
          updatedAt: previous.updatedAt,
          breakOffsets: previous.reasoningBreakOffsets,
        }
      : null,
    {
      userMessageId: entry.userMessageId,
      reasoning: entry.reasoning,
      reasoningUpdatedAt: entry.updatedAt,
    },
  );
  feed = {
    ...feed,
    [entryKey]: {
      ...entry,
      reasoningBreakOffsets: snapshot.breakOffsets,
    },
  };
  emit();
}

export function clearLiveReasoning(botId: string, turnId: string): void {
  const entryKey = key(botId, turnId);
  if (!(entryKey in feed)) return;
  const next = { ...feed };
  delete next[entryKey];
  feed = next;
  emit();
}

export function clearBotLiveReasoning(botId: string): void {
  const next = Object.fromEntries(
    Object.entries(feed).filter(([, entry]) => entry.botId !== botId),
  );
  if (Object.keys(next).length === Object.keys(feed).length) return;
  feed = next;
  emit();
}

export function useLiveReasoningFeed(): Feed {
  return useSyncExternalStore(subscribe, getLiveReasoningFeed, () => ({}));
}
