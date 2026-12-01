import type { ToolActivityCall } from "../activity/agentActivity";
import { mergeActivityCalls } from "../activity/agentActivity";
import type { ReasoningSegment } from "../interleave";
import { isAskUserQuestionCall, toolReaderKey } from "../toolIdentity";

export type TurnActivityPart =
  | { kind: "reasoning"; key: string; text: string; offset: number | null }
  | { kind: "tool"; key: string; call: ToolActivityCall; offset: number | null };

export interface TurnActivity {
  parts: TurnActivityPart[];
  waiting?: "approval" | "question";
  terminalError?: boolean;
  /** Cross-kind chronology is only known when every item has a distinct offset. */
  ordered: boolean;
  calls: ToolActivityCall[];
}

interface TurnActivityInput {
  userMessageId: string;
  turnId?: string;
  reasoning: string;
  reasoningSegments?: readonly ReasoningSegment[];
  calls?: readonly ToolActivityCall[];
}

/** A view of one turn, not a new event store. Never parse reasoning as actions.
 * Missing/ambiguous anchors produce a reasoning-then-tools disclosure without
 * claiming that is the order in which those events occurred. */
export function buildTurnActivity({
  userMessageId,
  turnId,
  reasoning,
  reasoningSegments,
  calls = [],
}: TurnActivityInput): TurnActivity {
  const scoped = calls.filter((call) =>
    turnId && call.turnId ? call.turnId === turnId : call.messageId === userMessageId);
  // The existing merger knows how to coalesce HTTP and unified-SSE copies.
  const merged = mergeActivityCalls([], scoped).filter((call) => !isAskUserQuestionCall(call));
  const completeSegments = reasoningSegments?.length &&
    reasoningSegments.map((segment) => segment.text).join("") === reasoning &&
    reasoningSegments.every((segment) => Number.isFinite(segment.offset) && segment.offset >= 0);
  const thoughts: TurnActivityPart[] = completeSegments
    ? reasoningSegments.map((segment, index) => ({
        kind: "reasoning", key: `reasoning-${index}`, text: segment.text, offset: segment.offset,
      }))
    : reasoning.trim()
      ? [{ kind: "reasoning", key: "reasoning", text: reasoning, offset: null }]
      : [];
  const tools: TurnActivityPart[] = merged.map((call) => ({
    kind: "tool", key: toolReaderKey(call), call,
    offset: typeof call.textOffset === "number" && Number.isFinite(call.textOffset) && call.textOffset >= 0
      ? call.textOffset : null,
  }));
  const parts = [...thoughts, ...tools];
  const offsets = parts.map((part) => part.offset);
  const ordered = parts.length > 0 && offsets.every((offset) => offset !== null) &&
    new Set(offsets).size === offsets.length;
  if (ordered) parts.sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
  return { parts, ordered, calls: merged };
}
