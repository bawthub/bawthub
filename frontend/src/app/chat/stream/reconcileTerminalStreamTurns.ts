import { useChatStore, type TokenUsage } from "../useChatStore";
import { terminalTurnStatus } from "../turnLogs";
import { handleTurnComplete } from "../useUnifiedEventStream";
import type { ChangedFilesSummary } from "../changedFiles/types";

interface StreamTurnRecord {
  id?: string;
  status?: string;
  ended_at?: string | null;
  trigger_message_id?: string | null;
  assistant_message_id?: string | null;
  session_id?: string | null;
  model?: string | null;
  response_preview?: string | null;
  response_preview_truncated?: boolean;
  token_usage?: TokenUsage | null;
  changed_files?: ChangedFilesSummary | null;
}

/** Recover the exact finished HTTP turns when their separate SSE completion was lost.
 * Never infer completion from a missing row or from another turn on this bot. */
export function reconcileTerminalStreamTurns(
  botId: string,
  userId: string,
  streamSessions: ReadonlyMap<string, string | null | undefined>,
  turns: StreamTurnRecord[],
): void {
  for (const turn of turns) {
    const status = terminalTurnStatus(turn);
    if (!turn.id || !turn.trigger_message_id || !streamSessions.has(turn.trigger_message_id) || !status) continue;
    const store = useChatStore.getState();
    if (store.turnCompletions[`${botId}:${turn.id}`]) continue;
    store.setTurnMessageMapping(botId, turn.id, turn.trigger_message_id);
    handleTurnComplete({
      _type: "turn_complete",
      bot_id: botId,
      user_id: userId,
      turn_id: turn.id,
      assistant_message_id: turn.assistant_message_id,
      session_id: streamSessions.get(turn.trigger_message_id) ?? turn.session_id,
      status,
      ts: turn.ended_at ? Date.parse(turn.ended_at) / 1000 : Date.now() / 1000,
      // A failed turn's saved text explains the failure; without it the page
      // falls back to a generic note.
      ...(status !== "completed" && turn.response_preview && !turn.response_preview_truncated
        ? { response_text: turn.response_preview } : {}),
      ...(turn.model ? { model: turn.model } : {}),
      ...(turn.token_usage ? { token_usage: turn.token_usage } : {}),
      ...(turn.changed_files ? { changed_files: turn.changed_files } : {}),
    });
  }
}
