import { useMemo } from "react";

import { isBotBusy } from "../turns/liveTurns";
import { useChatStore } from "../useChatStore";
import { useChatStreamSummary } from "./ChatStreamContext";

/**
 * Every busy bot (`isBotBusy`), for the bot rail, the Chat nav badge and any
 * other list of bots. Must be used inside <ChatStreamProvider>.
 */
export function useStreamingBotIds(): Set<string> {
  const { streamingBotIds } = useChatStreamSummary();
  const activeTurnsByBot = useChatStore((s) => s.activeTurnsByBot);

  return useMemo(() => new Set(
    [...streamingBotIds, ...Object.keys(activeTurnsByBot)]
      .filter((botId) => isBotBusy(botId, streamingBotIds, activeTurnsByBot)),
  ), [streamingBotIds, activeTurnsByBot]);
}
