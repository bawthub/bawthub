/**
 * TASK-705 al fix F1: the "match a completed turn to a pending link snapshot
 * and dispatch the write" step, extracted from useAutoLinkBoundTask so it can
 * be tested without spinning up React + router + TanStack + zustand + SSE.
 *
 * The critical invariant this function locks: the mutation vars come from the
 * PENDING SNAPSHOT — never from any live URL/binding state. A turn dispatched
 * under TASK-A must link to TASK-A even if the user cleared the chip or
 * navigated to `?task=TASK-B` between send and complete.
 */
import { isCanonicalUuid } from "./canonicalIds";

export interface PendingLink {
  taskRef: string;
  sessionId: string;
  botId: string;
  triggerMessageId: string;
}

export interface AutoLinkVars {
  taskRef: string;
  sessionId: string;
  triggerMessageId: string;
  botId: string;
  turnId: string | null;
  source: "CHAT";
}

/** Narrow shape of the turn_complete event we consume; matches TurnCompleteEvent. */
export interface AutoLinkTurnCompleteInput {
  bot_id?: string | null;
  turn_id?: string | null;
  status?: string | null;
  session_id?: string | null;
}

export interface DispatchAutoLinkArgs {
  event: AutoLinkTurnCompleteInput;
  /** Mutable pending Map keyed by triggerMessageId — entries are removed on fire. */
  pending: Map<string, PendingLink>;
  /** Resolve turn_id → trigger_message_id via useChatStore.turnToMessageId. */
  resolveTriggerMessageId: (botId: string, turnId: string) => string | null;
  /** The mutation.mutate callable. Called only when a match dispatches. */
  mutate: (vars: AutoLinkVars) => void;
}

/**
 * Returns true iff a pending entry was found and mutate was called.
 */
export function dispatchAutoLinkForCompletedTurn({
  event,
  pending,
  resolveTriggerMessageId,
  mutate,
}: DispatchAutoLinkArgs): boolean {
  if (!event || event.status !== "completed") return false;
  const bot = typeof event.bot_id === "string" ? event.bot_id : "";
  const turnId = typeof event.turn_id === "string" ? event.turn_id : "";
  if (!bot || !turnId) return false;
  const mapped = resolveTriggerMessageId(bot, turnId);
  if (!mapped) return false;
  const snapshot = pending.get(mapped);
  if (!snapshot) return false;
  pending.delete(mapped);
  // TASK-709 semantics: prefer the durable server session_id when present
  // and canonical, otherwise fall back to the snapshot's session. Never read
  // from any live URL/binding state — pending is the authority.
  const sessionId =
    typeof event.session_id === "string" && isCanonicalUuid(event.session_id)
      ? event.session_id
      : snapshot.sessionId;
  if (!isCanonicalUuid(sessionId)) return false;
  mutate({
    // taskRef ALWAYS from the snapshot. The fix. Do not touch.
    taskRef: snapshot.taskRef,
    sessionId,
    triggerMessageId: snapshot.triggerMessageId,
    botId: snapshot.botId,
    turnId,
    source: "CHAT",
  });
  return true;
}
