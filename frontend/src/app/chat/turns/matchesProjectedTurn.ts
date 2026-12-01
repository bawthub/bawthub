import type { BotChatState } from "../useChatStore";

/** The provider may retire a matching HTTP stream before the pane receives
 * app:turn-complete. Its turn→user mapping and active message marker survive
 * until the pane finalizes, so they still identify the exact local turn. */
export function matchesProjectedTurn(turnId: string, state: Pick<BotChatState,
  "turnToMessageId" | "activeStreamMessageId" | "lastStreamUserMsgId">): boolean {
  const userMessageId = state.turnToMessageId[turnId];
  return !!userMessageId &&
    (state.activeStreamMessageId === userMessageId || state.lastStreamUserMsgId === userMessageId);
}
