import type { ResumeController } from "./useResumeController";
import { chatTrace } from "../chatDebug";

export interface PendingTurnRecord {
  id?: string;
  trigger_message_id?: string;
}

interface StartPendingTurnRecoveryArgs {
  resumeController: ResumeController;
  bot: string;
  user: string | null;
  pendingTurns: PendingTurnRecord[];
  botPending: Map<string, string>;
  setTurnMessageMapping: (bot: string, turnId: string, messageId: string) => void;
  bumpPendingTurns: () => void;
}

export interface PendingTurnRecoveryResult {
  latestMessageId: string | null;
  reKeyMap: Record<string, string>;
}

/**
 * Register turns that outlived their HTTP response, then start durable turn-log
 * reconciliation. The normal `turn_complete` SSE remains the fast path; the
 * poll synthesizes that same event if the separate lifecycle channel is delayed
 * or lost.
 */
export function startPendingTurnRecovery({
  resumeController,
  bot,
  user,
  pendingTurns,
  botPending,
  setTurnMessageMapping,
  bumpPendingTurns,
}: StartPendingTurnRecoveryArgs): PendingTurnRecoveryResult {
  const reKeyMap: Record<string, string> = {};
  let latestMessageId: string | null = null;
  const turnIds: string[] = [];

  for (const turn of pendingTurns) {
    if (!turn.id) continue;
    turnIds.push(turn.id);
    if (botPending.has(turn.id)) continue;

    const messageId = turn.trigger_message_id || turn.id;
    botPending.set(turn.id, messageId);
    setTurnMessageMapping(bot, turn.id, messageId);
    if (turn.trigger_message_id) reKeyMap[turn.id] = turn.trigger_message_id;
    latestMessageId = messageId;
    chatTrace("[ChatUI] Agent turn still running, tracking:", turn.id, "→", messageId);
  }

  bumpPendingTurns();
  resumeController.start({ bot, user, additionalTurnIds: turnIds });
  return { latestMessageId, reKeyMap };
}
