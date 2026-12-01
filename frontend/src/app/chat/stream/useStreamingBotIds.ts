import { useMemo } from "react";

import { useChatStore } from "../useChatStore";
import { useChatStreamSummary } from "./ChatStreamContext";

/**
 * Unified set of bot slugs currently mid-turn.
 *
 * Merges the SAME three sources the bot rail (FloatingBotList) has always
 * used, so any consumer (e.g. the Chat nav badge) reflects EXACTLY what the
 * rail shows — no drift:
 *   1. Local HTTP streams started by this tab (ChatStreamContext).
 *   2. Refresh-hydration (/api/chat/active-bots) — fetched ONCE by the
 *      provider on mount, not per consumer. Covers bots already mid-turn at
 *      page-load.
 *   3. SSE turn_start / turn_complete lifecycle (useChatStore.activeTurnsByBot)
 *      — turns started by ANY client (other tab, CLI, scheduled job, agent
 *      bridge) after page-load.
 *
 * Sources overlap intentionally; the Set dedupes by botId so there's no
 * double-count. Reads shared client state only — makes NO API calls of its own.
 * Must be called inside <ChatStreamProvider>.
 */
export function useStreamingBotIds(): Set<string> {
  const { streamingBotIds, hydratedStreamingBotIds } = useChatStreamSummary();
  const activeTurnsByBot = useChatStore((s) => s.activeTurnsByBot);

  return useMemo(() => {
    const set = new Set<string>(streamingBotIds);
    for (const id of hydratedStreamingBotIds) set.add(id);
    for (const [botId, turnIds] of Object.entries(activeTurnsByBot)) {
      if (turnIds && turnIds.length > 0) set.add(botId);
    }
    return set;
  }, [streamingBotIds, hydratedStreamingBotIds, activeTurnsByBot]);
}
