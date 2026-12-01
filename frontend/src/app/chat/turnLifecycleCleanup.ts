import { clearBotLiveReasoning } from "./reasoning/liveReasoningFeed";
import { useChatStore } from "./useChatStore";

/**
 * Retire the store-backed projection for one completed turn.
 *
 * The unified SSE event is authoritative; cleanup cannot depend on a mounted
 * ChatUI having already registered the turn in its component-local pending map.
 * Always read fresh Zustand state here because removeActiveTurn runs immediately
 * before this helper and a previously captured state object is already stale.
 */
export function cleanupCompletedTurnProjection(
  botId: string,
  turnId: string,
  mappedUserMessageId: string | undefined,
): void {
  const store = useChatStore.getState();
  const botState = store.getBotState(botId);
  // Tools carry a turn identity even when history/turn_start was missed. Never
  // settle another concurrent turn just because its bot or message is shared.
  const activity = { ...botState.activityByMessageId };
  let changed = false;
  for (const [messageId, calls] of Object.entries(activity)) {
    if (!calls.some((call) => call.turnId === turnId && call.status === "pending")) continue;
    changed = true;
    activity[messageId] = calls.map((call) => call.turnId === turnId && call.status === "pending"
      ? { ...call, status: "interrupted" as const } : call);
  }
  // This is an exact state transition, not a cross-source merge: heuristic
  // name/slot dedup must not settle a sibling's same-name legacy tool.
  if (changed) store.setActivity(botId, activity);
  mappedUserMessageId ??= botState.turnToMessageId[turnId];
  if (!mappedUserMessageId) return;
  const remainingTurns = store.activeTurnsByBot[botId] ?? [];
  const sameMessageStillActive = remainingTurns.some(
    (remainingTurnId) => botState.turnToMessageId[remainingTurnId] === mappedUserMessageId,
  );
  if (sameMessageStillActive) return;

  store.clearPartialResponse(botId, mappedUserMessageId);
  if (botState.activeStreamMessageId === mappedUserMessageId) {
    store.setActiveStreamMessageId(botId, null);
  }
  if (botState.lastStreamUserMsgId === mappedUserMessageId) {
    store.setLastStreamUserMsgId(botId, null);
  }
}

/**
 * A session reset kills every SDK turn and every UI projection for this bot.
 *
 * Pending approvals are deliberately NOT touched here (TASK-1366): client
 * approval state changes only via approval events. MCP approvals
 * (continuation_owner=server) survive the reset. Native harness approvals the
 * reset kills are NOT yet resolved server-side (TASK-1367); that path is
 * dormant while native require_approval is disabled.
 */
export function resetBotInFlightProjection(botId: string): void {
  clearBotLiveReasoning(botId);
  const store = useChatStore.getState();
  store.clearAllPartialResponses(botId);
  store.setActiveStreamMessageId(botId, null);
  store.setLastStreamUserMsgId(botId, null);
  store.resetTurnMessageMappings(botId, {});
  store.resolvePendingActivity(botId);
  store.clearPendingQuestion(botId);
}
