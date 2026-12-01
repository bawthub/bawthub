import { useChatStore } from "../useChatStore";
import { eventTargetsDisplayedThread } from "./currentDisplayedThread";
import { normalizeSessionResumption } from "./sessionResumption";

type AcceptedResumption = {
  botId: string;
  userId: string | null;
  receipt: NonNullable<ReturnType<typeof normalizeSessionResumption>>;
};
const listeners = new Set<(event: AcceptedResumption) => void>();

/** Live acceptance only: historical receipt hydration must not change browse Back. */
export function subscribeSessionResumed(listener: (event: AcceptedResumption) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Shared by HTTP and unified SSE. Selection, optimistic sends and queue receipts
 * are not authority; only the committed server receipt can annotate a prompt. */
export function handleSessionResumed(raw: unknown, expected?: { botId: string; userMessageId: string }): boolean {
  if (!raw || typeof raw !== "object") return false;
  const event = raw as Record<string, unknown>;
  if (event._type !== "session_resumed" && event.object !== "chat.completion.session_resumed") return false;
  const receipt = normalizeSessionResumption(event.session_resumption);
  const bot = event.bot_id;
  const trigger = event.trigger_message_id;
  if (!receipt || typeof bot !== "string" || !bot || typeof trigger !== "string" || !trigger ||
      event.session_id !== receipt.sessionId || event.turn_id !== receipt.turnId ||
      (expected && (bot !== expected.botId || trigger !== expected.userMessageId)) ||
      !eventTargetsDisplayedThread(bot, receipt.sessionId)) return false;
  const store = useChatStore.getState();
  const message = store.getBotState(bot).messages.find((row) => row.id === trigger && row.role === "user");
  if (!message) return false; // History recovers the receipt if its prompt is not loaded.
  for (const listener of listeners) listener({
    botId: bot, userId: typeof event.user_id === "string" ? event.user_id : null, receipt,
  });
  const old = message.sessionResumption;
  if (old?.turnId === receipt.turnId && old.sessionId === receipt.sessionId &&
      old.previousSessionId === receipt.previousSessionId && old.acceptedAt === receipt.acceptedAt &&
      old.sessionStartedAt === receipt.sessionStartedAt && old.title === receipt.title) return true;
  store.upsertMessage(bot, { ...message, sessionResumption: receipt });
  return true;
}
