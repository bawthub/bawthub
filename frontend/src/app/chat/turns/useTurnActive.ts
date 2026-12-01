import { useChatStore } from "../useChatStore";

interface TurnActivityInputs {
  isLoading: boolean;
  isStreaming: boolean;
  pendingToolCalls: number;
}

/** Single definition of "a turn is live for this bot": local send/stream,
 *  pending tool calls, or a server-tracked active turn. Drives the composer's
 *  Stop button and the scroll controller's follow room (TASK-1101). */
export function useTurnActive(
  selectedBot: string,
  { isLoading, isStreaming, pendingToolCalls }: TurnActivityInputs,
): boolean {
  const serverTurnActive = useChatStore(
    (s) => (s.activeTurnsByBot[selectedBot]?.length ?? 0) > 0,
  );
  return isLoading || isStreaming || pendingToolCalls > 0 || serverTurnActive;
}
