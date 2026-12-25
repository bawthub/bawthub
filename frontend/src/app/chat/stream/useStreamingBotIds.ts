import { useMemo } from "react";

import { isBotBusy } from "../turns/liveTurns";
import { useStartingOrdinaryTurns } from "../turns/startingQueuedTurns";
import { useChatStore } from "../useChatStore";
import { useChatStreamSummary } from "./ChatStreamContext";

/**
 * Every busy bot (`isBotBusy`), for the bot rail, the Chat nav badge and any
 * other list of bots. Must be used inside <ChatStreamProvider>.
 */
export function useStreamingBotIds(): Set<string> {
  const { streamingBotIds } = useChatStreamSummary();
  const activeTurnsByBot = useChatStore((s) => s.activeTurnsByBot);
  const starting = useStartingOrdinaryTurns((s) => s.messages);

  return useMemo(() => new Set(
    [...streamingBotIds, ...Object.keys(activeTurnsByBot), ...Object.values(starting).map((entry) => entry.botId)]
      .filter((botId) => isBotBusy(botId, streamingBotIds, activeTurnsByBot, starting)),
  ), [streamingBotIds, activeTurnsByBot, starting]);
}
