import { useChatStore } from "../useChatStore";
import type { Message } from "../messageTypes";
import { absorbJoined } from "../turns/joinedMessages";
import { useQueuedSteers } from "../turns/queuedSteers";
import { useOrdinaryQueuedDeliveries } from "../turns/ordinaryQueuedDeliveries";
import type { ChatStreamContextValue } from "./ChatStreamContext";
import { maintenanceQueuedMessage } from "./maintenanceAck";
import { resolveSteerTurn, shouldSendOrdinaryCompletionAfterSteerFailure } from "./resolveSteerTurn";
import { localSteerAnchor } from "./steerAnchor";
import { runSteerRefusal, type SteerCaps } from "./steerCaps";
import { SteerRequestError, type SteerPriority } from "./steerRequest";
import { eventTargetsDisplayedThread } from "../threads/currentDisplayedThread";
import { noteSentHere } from "../voice/speakerClaims";

/** Steer the same conversation; hand other conversations to normal admission. */
export async function queueActiveTurnMessage({
  botId, userId, message, streams, steerTurnId = null, sessionId = null,
  requestText = message.content, fetcher = fetch,
  priority, targetTurnId = null, recoverySince, beforeDeliver, fallbackCaps, attachmentIds = [],
  painted = false, join, onJoined,
}: {
  botId: string;
  userId: string;
  message: Message & { id: string };
  streams: ChatStreamContextValue["streams"];
  steerTurnId?: string | null;
  /** Pane-selected durable conversation, not a bridge/SDK session key. */
  sessionId?: string | null;
  /** Task dispatch keeps its complete instructions, not just the visible summary. */
  requestText?: string;
  fetcher?: typeof fetch;
  /** Omitted = the upstream default (`next`). */
  priority?: SteerPriority;
  recoverySince?: number;
  beforeDeliver?: () => void;
  /** The bot's caps hint, used only when the active run reports no caps (TASK-1243). */
  fallbackCaps?: SteerCaps | null;
  /** Exact-turn recovery never falls back to a new completion (TASK-1160). */
  targetTurnId?: string | null;
  /** TASK-774: uploaded image asset IDs that ride the steer. */
  attachmentIds?: string[];
  /** TASK-2067: the caller already painted `message` before the lookup. It is
   *  withdrawn wherever the lookup would not have painted it. */
  painted?: boolean;
  /** TASK-4901: the waiting message `message` is drawn in. */
  join?: string;
  /** The server added it to that one; it has no row of its own any more. */
  onJoined?: () => void;
}): Promise<boolean> {
  if (!painted) return resolveAndDeliver();
  let kept = false;
  try {
    const delivered = await resolveAndDeliver(() => { kept = true; });
    if (!kept) useChatStore.getState().removeMessage(botId, message.id);
    return delivered;
  } catch (error) {
    if (!kept) useChatStore.getState().removeMessage(botId, message.id);
    throw error;
  }

  async function resolveAndDeliver(keep: () => void = () => {}): Promise<boolean> {
  const store = useChatStore.getState();
  const bot = store.getBotState(botId);
  const local = targetTurnId ? null : localSteerAnchor(botId, streams, steerTurnId);
  let sourceId = local?.interruptSourceMessageId ?? null;
  // A bubble already painted in this reply stays where it is (TASK-4839).
  let offset = (painted && sourceId && message.interruptSourceMessageId === sourceId ? message.interruptContentOffset : null)
    ?? local?.interruptContentOffset ?? null;
  const anchor = () => ({
    ...message,
    ...(sourceId && offset !== null ? { interruptSourceMessageId: sourceId, interruptContentOffset: offset } : {}),
  });
  // Resolve before painting an interrupt: the bot-wide stream may belong to
  // another conversation, including when the local SSE cache is stale.
  const resolution = await resolveSteerTurn(botId, userId, fetcher);
  if (!resolution.ok) {
    throw new SteerRequestError(null, `Could not verify the active turn: ${resolution.detail}`, "lookup");
  }
  if (targetTurnId && resolution.turnId !== targetTurnId) {
    throw new SteerRequestError(409, resolution.turnId ? "active_run_mismatch" : "no_active_run", "lookup");
  }
  const targetSessionId = sessionId ?? resolution.sessionId;
  const show = () => eventTargetsDisplayedThread(botId, targetSessionId);
  const ordinary = (refusal?: string | null) => {
    // TASK-3406: the queued chip says why this couldn't steer.
    if (refusal) useOrdinaryQueuedDeliveries.getState().noteSteerRefusal(message.id, refusal);
    if (show()) {
      store.upsertMessage(botId, maintenanceQueuedMessage(message));
      keep();
    }
    return false;
  };
  if (sessionId && resolution.turnId && sessionId !== resolution.sessionId) {
    if (targetTurnId) {
      throw new SteerRequestError(409, resolution.sessionId ? "session_mismatch" : "session_unavailable", "lookup");
    }
    // A starting turn may not have a durable binding yet. Ordinary admission
    // validates the explicit session independently; never inject into this run.
    return ordinary();
  }
  const refusal = resolution.turnId
    ? runSteerRefusal(resolution.steerCaps, fallbackCaps, priority, attachmentIds.length > 0)
    : null;
  if (refusal && targetTurnId) throw new SteerRequestError(409, refusal, "lookup");
  if (!resolution.turnId || refusal) return ordinary(refusal);
  if (resolution.triggerMessageId && sourceId !== resolution.triggerMessageId) {
    sourceId = resolution.triggerMessageId;
    const matchingStream = Object.values(streams).find((stream) => stream.botId === botId && stream.userMessageId === sourceId);
    offset = matchingStream?.content.length ?? bot.partialResponseByUserMsgId[sourceId]?.length ?? 0;
  }
  if (show()) {
    store.upsertMessage(botId, anchor());
    keep();
  }

  noteSentHere(message.id);
  useQueuedSteers.getState().begin(message.id, { botId, userId, turnId: resolution.turnId, priority, recoverySince });
  const confirmedDelivered = () => {
    const entry = useQueuedSteers.getState().messages[message.id];
    return entry?.botId === botId && entry.userId === userId && entry.turnId === resolution.turnId
      && (entry.state === "started" || entry.state === "completed");
  };
  try {
    beforeDeliver?.();
    let response: Response;
    try {
      response = await fetcher("/api/chat/steer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          turnId: resolution.turnId, message: requestText, messageId: message.id,
          contentOffset: offset, botId, userId, ...(priority ? { priority } : {}),
          ...(sessionId ? { sessionId } : {}),
          ...(targetTurnId ? { allowQueue: false } : {}),
          ...(attachmentIds.length ? { attachmentIds } : {}),
          ...(join ? { join } : {}),
        }),
      });
    } catch (error) {
      throw new SteerRequestError(null, error instanceof Error ? error.message : String(error));
    }
    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; detail?: string; persisted?: boolean; can_escalate?: boolean; can_cancel?: boolean; queued?: boolean; session_id?: string; joined_to?: string | null }
      | null;
    if (response.ok && payload?.joined_to && payload.joined_to !== message.id) {
      absorbJoined(botId, payload.joined_to, [message.id]);
      useQueuedSteers.getState().remove(message.id);
      onJoined?.();
      return true;
    }
    // Exact-message lifecycle evidence outranks a late HTTP response, including
    // an apparent refusal. Never erase delivery or start a duplicate fallback.
    if (confirmedDelivered()) return true;
    if (!response.ok) {
      // The durable session fence refused dispatch. Reuse the same UUID in
      // session-bound normal admission, never after uncertainty.
      const sessionRefused = sessionId && response.status === 409 &&
        (payload?.detail === "session_mismatch" || payload?.detail === "session_unavailable");
      if (!targetTurnId && (sessionRefused || shouldSendOrdinaryCompletionAfterSteerFailure(response.status, payload) ||
          (attachmentIds.length > 0 && response.status === 422 && payload?.detail === "steer_attachment_unresolved"))) {
        useQueuedSteers.getState().remove(message.id);
        return ordinary(payload?.detail);
      }
      throw new SteerRequestError(response.status, payload?.detail || `HTTP ${response.status}`);
    }
    if (sessionId && (payload?.ok !== true || payload.session_id !== sessionId)) {
      throw new SteerRequestError(null, "Steer acknowledgement conversation mismatch; delivery is unconfirmed");
    }
    if (targetTurnId && (payload?.ok !== true || payload?.queued)) {
      throw new SteerRequestError(null, "Recovery was not acknowledged as a same-turn continuation");
    }
    if (payload?.queued && show()) store.upsertMessage(botId, maintenanceQueuedMessage(message));
    if (payload?.persisted === false) console.error("[ChatUI] steer accepted but history persistence failed", payload);
    const steers = useQueuedSteers.getState();
    steers.accepted(message.id, payload?.can_escalate === true, payload?.can_cancel === true, payload?.queued === true);
    // TASK-1317: settle an ACK that lost the race to turn completion.
    if (useChatStore.getState().turnCompletions[`${botId}:${resolution.turnId}`]) steers.turnEnded(botId, resolution.turnId);
    return true;
  } catch (error) {
    if (confirmedDelivered()) return true;
    const steers = useQueuedSteers.getState();
    if (error instanceof SteerRequestError && error.outcome === "uncertain") steers.fail(message.id, error.message);
    else steers.remove(message.id);
    if (error instanceof SteerRequestError) throw error;
    throw new Error(`Could not steer the active turn: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
}
