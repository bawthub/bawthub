import type { Message } from "../useChatStore";

export interface DroppedAgentStream {
  userMessageId: string;
  assistantMessageId: string;
  error: string;
}

interface RecoverDroppedAgentReplyArgs {
  assistantMessageId: string;
  loadRecentHistory: (showLoading?: boolean) => Promise<void>;
  getMessages: () => Message[];
}

/**
 * A dropped agent HTTP stream does not mean the agent turn stopped. Once the
 * turn is no longer active, refresh persisted history and confirm that the
 * backend-authored assistant row made it into the store before showing an
 * interruption error. The frontend supplies assistant_message_id on dispatch,
 * so an exact id match is the durable join rather than a content fingerprint.
 */
export async function recoverDroppedAgentReply({
  assistantMessageId,
  loadRecentHistory,
  getMessages,
}: RecoverDroppedAgentReplyArgs): Promise<boolean> {
  try {
    await loadRecentHistory(false);
  } catch {
    return false;
  }

  return getMessages().some(
    (message) => message.role === "assistant" && message.id === assistantMessageId,
  );
}
