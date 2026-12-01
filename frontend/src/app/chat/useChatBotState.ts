"use client";

/**
 * Per-bot chat store slices consumed by the ChatUI orchestrator.  Each
 * selector subscribes individually — only re-render when the specific slice
 * changes — exactly as the inline selectors did before extraction
 * (TASK-193 phase 7, verbatim move from ChatUI.tsx).
 */
import { useChatStore, type Message, type PendingApproval } from "./useChatStore";
import type { ToolActivityCall } from "./activity/agentActivity";

const EMPTY_MESSAGES: Message[] = [];
const EMPTY_ACTIVITY: Record<string, ToolActivityCall[]> = {};

/** Pending calls that are actually running. A call gated on a pending approval
 * is waiting on the user, not a live turn, so it must not light Stop or the
 * red status button (TASK-1364). A live turn still shows via the server's
 * active-turn list and the local stream flags. */
export function countRunningToolCalls(
  activity: Record<string, ToolActivityCall[]>,
  approvals: Record<string, PendingApproval> | undefined,
): number {
  const gated = Object.values(approvals ?? {});
  const awaiting = (c: ToolActivityCall) => gated.some(a =>
    (c.approvalRequestId && c.approvalRequestId === a.requestId) ||
    (c.toolUseId && c.toolUseId === (a.toolUseId ?? a.requestId)));
  return Object.values(activity).reduce(
    (n, calls) => n + calls.filter(c => c.status === "pending" && !awaiting(c)).length, 0,
  );
}

export function useChatBotState(selectedBot: string) {
  const messages = useChatStore(s => s.bots[selectedBot]?.messages ?? EMPTY_MESSAGES);
  const activityByMessageId = useChatStore(s => s.bots[selectedBot]?.activityByMessageId ?? EMPTY_ACTIVITY);
  const hasMore = useChatStore(s => s.bots[selectedBot]?.hasMore ?? false);
  const oldestTimestamp = useChatStore(s => s.bots[selectedBot]?.oldestTimestamp ?? null);
  // Forward-direction pagination — populated by the deep-link landing path
  // (loadHistoryAroundMessage) and by forward auto-loads. Stays false on the
  // legacy "load from newest" path because that path is anchored at the
  // live tail by definition.
  const hasMoreNewer = useChatStore(s => s.bots[selectedBot]?.hasMoreNewer ?? false);
  const newestTimestamp = useChatStore(s => s.bots[selectedBot]?.newestTimestamp ?? null);
  const historyUsesUserFilter = useChatStore(s => s.bots[selectedBot]?.historyUsesUserFilter ?? true);
  const activeStreamingMessageId = useChatStore(s => s.bots[selectedBot]?.activeStreamMessageId ?? null);
  const sseStatus = useChatStore(s => s.sseStatus);
  const pendingToolCalls = useChatStore(s => {
    const bot = s.bots[selectedBot];
    if (!bot) return 0;
    return countRunningToolCalls(bot.activityByMessageId, s.pendingApprovalsByBot[selectedBot]);
  });

  return {
    messages,
    activityByMessageId,
    hasMore,
    oldestTimestamp,
    hasMoreNewer,
    newestTimestamp,
    historyUsesUserFilter,
    activeStreamingMessageId,
    sseStatus,
    pendingToolCalls,
  };
}
