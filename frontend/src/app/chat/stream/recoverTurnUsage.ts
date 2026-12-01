import type { TokenUsage } from "../useChatStore";
import type { ChangedFilesSummary } from "../changedFiles/types";
import { fetchTurnLogsWithFallback } from "../turnLogs";
import { normalizePersistedUsage } from "../history/normalize";

interface TurnMetadataRecord {
  id?: string;
  trigger_message_id?: string | null;
  model?: string | null;
  ended_at?: string | null;
  token_usage?: TokenUsage | null;
  changed_files?: ChangedFilesSummary | null;
}

export interface RecoveredTurnMetadata {
  tokenUsage?: TokenUsage;
  changedFiles?: ChangedFilesSummary;
  completedAt?: string;
  model: string | null;
}

export function recoverTurnMetadataFromRecords(
  turns: TurnMetadataRecord[],
  turnId?: string | null,
  triggerMessageId?: string | null,
): RecoveredTurnMetadata | null {
  const turn = turns.find((candidate) =>
    (turnId && candidate.id === turnId) ||
    (triggerMessageId && candidate.trigger_message_id === triggerMessageId),
  );
  if (!turn) return null;
  const usage = normalizePersistedUsage(turn.token_usage);
  if (!usage && !turn.changed_files?.files.length && !turn.ended_at) return null;
  return {
    ...(usage ? { tokenUsage: usage } : {}),
    ...(turn.changed_files?.files.length ? { changedFiles: turn.changed_files } : {}),
    ...(turn.ended_at ? { completedAt: turn.ended_at } : {}),
    model: turn.model ?? null,
  };
}

export async function fetchRecoveredTurnMetadata(
  botId: string,
  userId: string,
  turnId?: string | null,
  triggerMessageId?: string | null,
): Promise<RecoveredTurnMetadata | null> {
  const params = new URLSearchParams({ bot_id: botId, limit: "10" });
  if (userId) params.set("user_id", userId);
  const response = await fetchTurnLogsWithFallback(params);
  if (!response?.ok) return null;
  const payload = (await response.json()) as { turns?: TurnMetadataRecord[] };
  return recoverTurnMetadataFromRecords(
    payload.turns ?? [],
    turnId,
    triggerMessageId,
  );
}
