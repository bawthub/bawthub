import { useChatStore } from "../useChatStore";
import { useSideChats } from "../sideChat/sideChatStore";
import type { ChatStreamContextValue } from "./ChatStreamContext";

type SteerAnchor = { interruptSourceMessageId: string; interruptContentOffset: number };

/**
 * Where a message sent now lands in the running reply, from what this page
 * already knows. TASK-4839: the send paints with it, or the message sits above
 * the whole reply until the active-turn lookup answers and then jumps down.
 */
export function localSteerAnchor(
  botId: string, streams: ChatStreamContextValue["streams"], steerTurnId: string | null | undefined,
): SteerAnchor | null {
  const bot = useChatStore.getState().getBotState(botId);
  // TASK-3888: a side reply is never what Main's message interrupts.
  const isSide = (id: string | null | undefined) => !!id && !!useSideChats.getState().sideMessages[id];
  const stream = Object.values(streams).find(
    (s) => s.botId === botId && s.status === "streaming" && !isSide(s.userMessageId),
  );
  // A turn this page did not start (delivered, or joined after a reload) has no
  // stream and no active-stream pointer here, only its turn → prompt link.
  const running = steerTurnId ? bot.turnToMessageId[steerTurnId] ?? bot.activeStreamMessageId : null;
  const sourceId = stream?.userMessageId ?? running;
  if (!sourceId || isSide(sourceId)) return null;
  return {
    interruptSourceMessageId: sourceId,
    interruptContentOffset: stream?.content.length ?? bot.partialResponseByUserMsgId[sourceId]?.length ?? 0,
  };
}
