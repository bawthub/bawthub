import { onAppResync } from "@/lib/appResync";
import { isServerOutage } from "../../notifications/serverOutage";
import { fetchTurnLogs, terminalTurnStatus, type TurnLogRecord } from "../turnLogs";
import type { Message } from "../useChatStore";

export interface DroppedAgentStream {
  userMessageId: string;
  assistantMessageId: string;
  error: string;
  /** The reply text that arrived before the stream dropped. */
  content: string;
}

interface RecoverDroppedAgentReplyArgs {
  dropped: DroppedAgentStream;
  turns: readonly TurnLogRecord[];
  loadRecentHistory: (showLoading?: boolean) => Promise<void>;
  getMessages: () => Message[];
}

/**
 * A dropped HTTP stream does not mean the turn stopped. Once the turn is no
 * longer active, refresh persisted history and confirm that the
 * backend-authored assistant row made it into the store before showing an
 * interruption error. The frontend supplies assistant_message_id on dispatch,
 * so an exact id match is the durable join rather than a content fingerprint.
 * The part that streamed is in the store under that id too: when the turn
 * failed and nothing more was saved, that part alone is not a recovery.
 */
export async function recoverDroppedAgentReply({
  dropped,
  turns,
  loadRecentHistory,
  getMessages,
}: RecoverDroppedAgentReplyArgs): Promise<boolean> {
  try {
    await loadRecentHistory(false);
  } catch {
    return false;
  }

  const reply = getMessages().find(
    (message) => message.role === "assistant" && message.id === dropped.assistantMessageId,
  );
  if (!reply) return false;
  const turn = turns.find((row) => row.trigger_message_id === dropped.userMessageId);
  const ended = turn ? terminalTurnStatus(turn) : null;
  const failed = ended === "error" || ended === "timeout";
  return !(failed && dropped.content && reply.content.trim() === dropped.content.trim());
}

/**
 * Turn logs for a stream that broke off, or null when the read failed. While
 * the server can't be reached nobody knows how the turn is doing, so ask again
 * each time the connection comes back rather than call the reply lost. A read
 * that failed as the server came back is asked once more straight away.
 */
export async function fetchTurnLogsOnceReachable(params: URLSearchParams): Promise<TurnLogRecord[] | null> {
  for (let retried = false; ;) {
    const turns = await fetchTurnLogs(params);
    if (turns) return turns;
    if (!isServerOutage()) {
      if (retried) return null;
      retried = true;
      continue;
    }
    await new Promise<void>((resolve) => {
      const off = onAppResync(() => { off(); resolve(); });
    });
  }
}
