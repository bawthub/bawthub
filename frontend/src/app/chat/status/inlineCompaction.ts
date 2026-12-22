import { create } from "zustand";
import type { TurnCompaction } from "../messageTypes";

export type CompactionState = "compacting" | "pending" | "success" | "failed";

/** One compaction as the reply draws it. */
export interface CompactionMarker {
  key: string;
  state: CompactionState;
  /** Reply characters written before it. */
  offset: number;
  startedAt: number;
}

interface LiveTurnCompactions {
  turnId: string;
  entries: TurnCompaction[];
}

/** Running turns' compactions, keyed like their tool calls (bot + prompt).
 * The server sends the whole list on every phase change, so nothing here is
 * inferred from phases. After the turn, the reply's own usage carries it. */
export const useLiveCompactions = create<{ byPrompt: Record<string, LiveTurnCompactions> }>(() => ({ byPrompt: {} }));

const MAX_PROMPTS = 200;
const promptKey = (botId: string, userMessageId: string) => `${botId}:${userMessageId}`;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** The valid entries of a server compaction list; undefined when it has none. */
export function parseCompactions(value: unknown): TurnCompaction[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries = value.flatMap((raw): TurnCompaction[] => raw && finite(raw.started_at) && finite(raw.text_offset)
    ? [{
      started_at: raw.started_at,
      ended_at: finite(raw.ended_at) ? raw.ended_at : null,
      outcome: raw.outcome === "success" || raw.outcome === "failed" ? raw.outcome : null,
      text_offset: raw.text_offset,
    }] : []);
  return entries.length ? entries : undefined;
}

const endedCount = (entries: readonly TurnCompaction[]) => entries.filter((entry) => entry.ended_at !== null).length;

export function recordLiveCompactions(botId: string, turnId: string, userMessageId: string, value: unknown): void {
  const entries = parseCompactions(value);
  if (!entries) return;
  const key = promptKey(botId, userMessageId);
  useLiveCompactions.setState((state) => {
    const previous = state.byPrompt[key];
    // The list only grows and entries only settle, so a replayed or delayed
    // copy never knows more than what is already shown.
    if (previous?.turnId === turnId && (entries.length < previous.entries.length ||
        (entries.length === previous.entries.length && endedCount(entries) <= endedCount(previous.entries)))) return state;
    const byPrompt = { ...state.byPrompt };
    delete byPrompt[key]; // Re-adding moves it to the newest end for the cap.
    byPrompt[key] = { turnId, entries };
    const keys = Object.keys(byPrompt);
    if (keys.length > MAX_PROMPTS) delete byPrompt[keys[0]];
    return { byPrompt };
  });
}

export function useLiveCompactionsFor(botId: string, userMessageId: string | undefined): TurnCompaction[] | undefined {
  return useLiveCompactions(({ byPrompt }) => userMessageId ? byPrompt[promptKey(botId, userMessageId)]?.entries : undefined);
}

/** What the reply shows. A finished reply shows only compactions with a known
 * result; one the turn's end cut off has nothing left to report. */
export function compactionMarkers(entries: readonly TurnCompaction[] | undefined, live: boolean): CompactionMarker[] {
  return (entries ?? []).flatMap((entry): CompactionMarker[] => {
    const state = entry.outcome ?? (!live ? null : entry.ended_at === null ? "compacting" : "pending");
    return state ? [{ key: `compaction-${entry.started_at}`, state, offset: entry.text_offset, startedAt: entry.started_at }] : [];
  });
}
