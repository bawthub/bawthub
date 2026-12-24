import { useChatStreamSummary } from "../stream/ChatStreamContext";
import { useChatStore } from "../useChatStore";
import { isBotBusy } from "./liveTurns";

/** The bot is busy (`isBotBusy`), or this composer has a send in progress that
 *  no stream or turn shows yet. Drives the composer's Stop button and the
 *  scroll controller's follow room (TASK-1101). */
export function useTurnActive(selectedBot: string, sending: boolean): boolean {
  const { streamingBotIds } = useChatStreamSummary();
  const busy = useChatStore((s) => isBotBusy(selectedBot, streamingBotIds, s.activeTurnsByBot));
  return busy || sending;
}
