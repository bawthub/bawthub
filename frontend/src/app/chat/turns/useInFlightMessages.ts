import { useMemo } from "react";
import { useChatStore } from "../useChatStore";
import { startingQueuedMessageIds, useStartingOrdinaryTurns, type StartingTurn } from "./startingQueuedTurns";

export interface InFlightMessages {
  /** User messages whose turns are running. */
  active: ReadonlySet<string>;
  /** Those, and any whose queued receipt ended the local stream before the
   *  server's turn_start, so the typing bubble keeps its slot (TASK-2126). */
  inFlight: ReadonlySet<string>;
  starting: Record<string, StartingTurn>;
}

/** The bot's user messages that are being answered now, by id. The sets keep
 *  their identity while nothing in them changes. */
export function useInFlightMessages({ botId, isAgentBot, activeStreamingMessageId, pendingTurns }: {
  botId: string;
  isAgentBot: boolean;
  activeStreamingMessageId: string | null;
  /** Turn id → the message that started it. */
  pendingTurns: ReadonlyMap<string, string>;
}): InFlightMessages {
  const active = useMemo(() => {
    const ids = new Set<string>();
    if (activeStreamingMessageId) ids.add(activeStreamingMessageId);
    if (isAgentBot) for (const messageId of pendingTurns.values()) if (messageId) ids.add(messageId);
    return ids;
  }, [activeStreamingMessageId, isAgentBot, pendingTurns]);
  const starting = useStartingOrdinaryTurns((store) => store.messages);
  const serverTurnCount = useChatStore((store) => (store.activeTurnsByBot[botId] ?? []).length);
  const inFlight = useMemo(() => {
    const next = startingQueuedMessageIds(starting, botId, { isAgentBot, botBusy: active.size > 0 || serverTurnCount > 0 });
    return next.size === 0 ? active : new Set([...active, ...next]);
  }, [active, starting, botId, isAgentBot, serverTurnCount]);
  return { active, inFlight, starting };
}
