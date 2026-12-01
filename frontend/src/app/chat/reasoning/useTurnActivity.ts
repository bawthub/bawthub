import React from "react";
import { useChatStore } from "../useChatStore";
import type { ToolActivityCall } from "../activity/agentActivity";
import type { ActiveReasoningView } from "./useActiveReasoning";
import { buildTurnActivity, type TurnActivity } from "./turnActivity";
import type { PendingApproval } from "../useChatStore";

/** Waiting only counts when the approval belongs to THIS turn. A pending card
 * from an older turn must not mask a live turn's phase (TASK-1364). */
export function approvalBelongsToTurn(
  item: Pick<PendingApproval, "turnId" | "triggerMessageId" | "toolUseId" | "requestId">,
  activity: Pick<TurnActivity, "calls">, userMessageId: string, turnId?: string,
): boolean {
  if (turnId && item.turnId) return item.turnId === turnId;
  return item.triggerMessageId === userMessageId ||
    activity.calls.some((call) => (item.toolUseId && call.toolUseId === item.toolUseId) ||
      (call.approvalRequestId && call.approvalRequestId === item.requestId));
}

const EMPTY_CALLS: ToolActivityCall[] = [];
const EMPTY_BUCKET: Record<string, never> = {};

/** Subscribe to the one selected turn's existing tool bucket; no second feed. */
export function useTurnActivity(botId: string, stream: ActiveReasoningView | null) {
  const userMessageId = stream?.userMessageId ?? "";
  const turnId = stream?.turnId;
  const stored = useChatStore((state) =>
    state.bots[botId]?.activityByMessageId[userMessageId] ?? EMPTY_CALLS);
  const byTurn = useChatStore((state) =>
    state.bots[botId]?.activityByMessageId[turnId ?? ""] ?? EMPTY_CALLS);
  const approvals = useChatStore((state) => state.pendingApprovalsByBot[botId] ?? EMPTY_BUCKET);
  const questions = useChatStore((state) => state.pendingQuestionsByBot[botId] ?? EMPTY_BUCKET);
  const pending = stream?.pendingActivity ?? EMPTY_CALLS;
  const reasoning = stream?.reasoning ?? "";
  const segments = stream?.reasoningSegments;
  const terminalError = stream?.terminalError;
  return React.useMemo(() => {
    const activity = buildTurnActivity({
      userMessageId, turnId, reasoning, reasoningSegments: segments,
      calls: [...stored, ...byTurn, ...pending],
    });
    if (!userMessageId) return { ...activity, terminalError };
    const approval = Object.values(approvals).some((item) =>
      approvalBelongsToTurn(item, activity, userMessageId, turnId));
    const question = Object.values(questions).some((item) =>
      (turnId && item.turnId === turnId) ||
      activity.calls.some((call) => call.toolUseId === item.toolUseId));
    return {
      ...activity, terminalError,
      waiting: approval ? "approval" as const : question ? "question" as const : undefined,
    };
  }, [userMessageId, turnId, reasoning, segments, stored, byTurn, pending, approvals, questions, terminalError]);
}
