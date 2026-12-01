import { REASONING_IDLE_MS } from "./activeReasoning";

export interface ReasoningBurstSnapshot {
  userMessageId: string;
  reasoning: string;
  updatedAt: number;
  breakOffsets: number[];
}

interface ReasoningUpdate {
  userMessageId: string;
  reasoning: string;
  reasoningUpdatedAt: number;
}

/**
 * Track display-only boundaries between live reasoning bursts. The backend keeps
 * one cumulative reasoning string for the durable turn; when that string grows
 * after the floater's idle cutoff, its retained prefix becomes an earlier burst
 * and the new suffix becomes the current burst.
 */
export function updateReasoningBurstSnapshot(
  previous: ReasoningBurstSnapshot | null,
  next: ReasoningUpdate,
): ReasoningBurstSnapshot {
  if (!previous || previous.userMessageId !== next.userMessageId) {
    return {
      userMessageId: next.userMessageId,
      reasoning: next.reasoning,
      updatedAt: next.reasoningUpdatedAt,
      breakOffsets: [],
    };
  }

  const extendsPrevious =
    next.reasoning.length > previous.reasoning.length &&
    next.reasoning.startsWith(previous.reasoning);
  const resumedAfterIdle =
    next.reasoningUpdatedAt - previous.updatedAt >= REASONING_IDLE_MS;
  const breakOffsets = extendsPrevious
    ? previous.breakOffsets.filter((offset) => offset < next.reasoning.length)
    : [];

  if (
    extendsPrevious &&
    resumedAfterIdle &&
    previous.reasoning.trim().length > 0 &&
    breakOffsets[breakOffsets.length - 1] !== previous.reasoning.length
  ) {
    breakOffsets.push(previous.reasoning.length);
  }

  return {
    userMessageId: next.userMessageId,
    reasoning: next.reasoning,
    updatedAt: Math.max(previous.updatedAt, next.reasoningUpdatedAt),
    breakOffsets,
  };
}

export function latestReasoningBurstOffset(
  reasoning: string,
  breakOffsets: number[],
): number {
  return breakOffsets.reduce(
    (latest, offset) => offset > latest && offset < reasoning.length ? offset : latest,
    0,
  );
}

export function reasoningSinceOffset(reasoning: string, startOffset: number): string {
  const safeOffset = Math.max(0, Math.min(startOffset, reasoning.length));
  return reasoning.slice(safeOffset).trim();
}

export function splitReasoningAtOffsets(
  reasoning: string,
  breakOffsets: number[],
): string[] {
  const offsets = [0, ...breakOffsets, reasoning.length];
  const bursts: string[] = [];

  for (let index = 0; index < offsets.length - 1; index += 1) {
    const burst = reasoning.slice(offsets[index], offsets[index + 1]).trim();
    if (burst) bursts.push(burst);
  }

  return bursts;
}

export function splitReasoningBursts(snapshot: ReasoningBurstSnapshot): string[] {
  return splitReasoningAtOffsets(snapshot.reasoning, snapshot.breakOffsets);
}
