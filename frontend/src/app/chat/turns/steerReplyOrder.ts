import { parseTimestamp } from "../history/messageMerge";
import type { Message } from "../messageTypes";
import { useChatStore } from "../useChatStore";

// TASK-2146: a steer the server could not anchor to a text position stays a
// top-level row. History stores the turn's reply at its completion time, so a
// reload sorts every steer of that turn above the reply. Live commits stamp the
// reply next to its prompt instead, which put those steers below it. Keep the
// live reply just past its turn's latest steer so both views agree.
const AFTER_STEER_SECONDS = 0.001;

function seconds(value: Message["timestamp"]): number | null {
  return value == null ? null : parseTimestamp(value);
}

/** Same representation as `like` (epoch seconds or ISO string). */
function stampLike(like: Message["timestamp"], value: number): string | number {
  return typeof like === "number" ? value : new Date(value * 1000).toISOString();
}

function latestSteerSeconds(messages: readonly Message[], turnId: string): number | null {
  let latest: number | null = null;
  for (const message of messages) {
    if (message.role !== "user" || message.steerTurnId !== turnId) continue;
    const ts = seconds(message.timestamp);
    if (ts !== null && (latest === null || ts > latest)) latest = ts;
  }
  return latest;
}

/** The reply's ordering timestamp, moved past any later steer of its turn. */
export function replyTimestampAfterSteers<T extends string | number>(
  messages: readonly Message[], turnId: string | null | undefined, timestamp: T,
): T | string | number {
  if (!turnId) return timestamp;
  const steer = latestSteerSeconds(messages, turnId);
  const reply = seconds(timestamp);
  if (steer === null || reply === null || reply > steer) return timestamp;
  return stampLike(timestamp, steer + AFTER_STEER_SECONDS);
}

/**
 * TASK-3436: Stop swept this steer before its turn read it; llm-bawt re-runs it
 * as its own turn. It is no longer that turn's steer, so the stopped turn's
 * reply moves back above it (history order: the stopped turn sits directly
 * after its trigger), and later commits no longer stamp past it.
 */
export function releaseStopSweptSteer(botId: string, messageId: string): void {
  const store = useChatStore.getState();
  const bot = store.getBotState(botId);
  const steer = bot.messages.find(m => m.id === messageId && m.role === "user");
  const turnId = steer?.steerTurnId;
  if (!steer || !turnId) return;
  store.upsertMessage(botId, { ...steer, steerTurnId: undefined });
  const steerAt = seconds(steer.timestamp);
  if (steerAt === null) return;
  // The turn map may already be cleared when the sweep lands after turn end;
  // then the stopped reply is the one answering the nearest earlier prompt
  // that was stamped past this steer.
  const steerIndex = bot.messages.indexOf(steer);
  const mapped = bot.turnToMessageId[turnId];
  const reply = (mapped ? bot.messages.find(m => m.role === "assistant" && m.replyToMessageId === mapped) : undefined) ??
    bot.messages.slice(steerIndex + 1).find(m => {
      if (m.role !== "assistant" || !m.replyToMessageId) return false;
      const at = seconds(m.timestamp);
      const t = bot.messages.findIndex(x => x.id === m.replyToMessageId);
      return t >= 0 && t < steerIndex && at !== null && at > steerAt;
    });
  const trigger = reply ? bot.messages.find(m => m.id === reply.replyToMessageId) : undefined;
  const replyAt = reply ? seconds(reply.timestamp) : null;
  if (!reply?.id || trigger?.timestamp == null || replyAt === null || replyAt <= steerAt) return;
  const after = useChatStore.getState().getBotState(botId).messages;
  const timestamp = replyTimestampAfterSteers(after, turnId, stampLike(reply.timestamp, seconds(trigger.timestamp) ?? steerAt));
  store.removeMessage(botId, reply.id);
  store.upsertMessage(botId, { ...reply, timestamp });
}

/** A steer that lands after its turn's reply was committed moves that reply. */
export function reorderCommittedReplyAfterSteer(botId: string, turnId: string): void {
  const store = useChatStore.getState();
  const bot = store.getBotState(botId);
  const triggerId = bot.turnToMessageId[turnId];
  if (!triggerId) return;
  const reply = bot.messages.find(m => m.role === "assistant" && m.replyToMessageId === triggerId);
  if (!reply?.id || reply.timestamp == null) return;
  const timestamp = replyTimestampAfterSteers(bot.messages, turnId, reply.timestamp);
  if (timestamp === reply.timestamp) return;
  // upsertMessage keeps an existing row in place; reinsert it to re-sort.
  store.removeMessage(botId, reply.id);
  store.upsertMessage(botId, { ...reply, timestamp });
}
