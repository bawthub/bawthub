import type { ActiveReasoningView } from "./useActiveReasoning";

export interface VisiblePhase {
  userMessageId: string;
  turnId: string;
  since?: number;
  updatedAt: number;
}

/** True when `candidate` belongs to an older turn than `newerMessageId`.
 * Uses pane order when both messages are displayed, otherwise timestamps. */
function isOlderTurn(
  candidate: ActiveReasoningView,
  newerMessageId: string,
  newerAt: number,
  order: readonly string[],
): boolean {
  if (candidate.userMessageId === newerMessageId) return false;
  const a = order.indexOf(candidate.userMessageId);
  const b = order.indexOf(newerMessageId);
  if (a >= 0 && b >= 0) return a < b;
  return candidate.reasoningUpdatedAt <= newerAt;
}

/**
 * Pick what the reasoning overlay shows. A new turn must never display another
 * turn's reasoning (TASK-2703): a stream from an earlier user message loses to
 * the newer turn's phase, and a finished stream is hidden as soon as a newer
 * user message is in the pane, regardless of the idle timer.
 */
export function selectVisibleReasoning(
  stream: ActiveReasoningView | null,
  deferredStream: ActiveReasoningView | null,
  phase: VisiblePhase | null,
  userMessageOrder: readonly string[],
): ActiveReasoningView | null {
  const latestUserMessageId = userMessageOrder[userMessageOrder.length - 1];
  const stale = (view: ActiveReasoningView | null): boolean => {
    if (!view) return true;
    if (phase && isOlderTurn(view, phase.userMessageId, phase.updatedAt, userMessageOrder)) return true;
    if (!view.live && latestUserMessageId && latestUserMessageId !== view.userMessageId
      && userMessageOrder.includes(view.userMessageId)) return true;
    return false;
  };
  const current = stale(stream) ? null : stream;
  const deferred = stale(deferredStream) ? null : deferredStream;
  const phaseOnly: ActiveReasoningView | null = phase ? {
    userMessageId: phase.userMessageId, turnId: phase.turnId, live: true,
    reasoning: "", reasoningUpdatedAt: phase.updatedAt, reasoningBreakOffsets: [],
  } : null;
  if (current?.live) return current;
  if (phase && current?.userMessageId === phase.userMessageId) return { ...current, live: true };
  return phaseOnly ?? current ?? deferred;
}
