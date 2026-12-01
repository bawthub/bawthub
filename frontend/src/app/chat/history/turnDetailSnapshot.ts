import {
  mapToolEventsByMessageId,
  type ToolCallEvent,
  type ToolCallItem,
} from "../activity/agentActivity";
import { ingestLlmResponsesFromEvents } from "../activity/llmResponses";
import { ingestWorkersFromEvents } from "../activity/workerHistory";
import { extractResponseTextFromTurnDetail } from "./turnLogMessages";
import { buildTurnModel, type TurnModel } from "../turnModel";

interface TurnDetailPayload {
  id?: string;
  created_at?: string;
  model?: string;
  trigger_message_id?: string;
  response?: unknown;
  response_preview?: string;
  tool_calls?: ToolCallItem[];
  responses?: unknown[];
  workers?: unknown[];
}

const CACHE_MAX = 100;
const snapshotCache = new Map<string, Promise<TurnModel | null>>();

function remember(turnId: string, value: Promise<TurnModel | null>): Promise<TurnModel | null> {
  if (snapshotCache.has(turnId)) snapshotCache.delete(turnId);
  snapshotCache.set(turnId, value);
  while (snapshotCache.size > CACHE_MAX) {
    const oldest = snapshotCache.keys().next().value;
    if (oldest === undefined) break;
    snapshotCache.delete(oldest);
  }
  return value;
}

/** Load one settled turn into the same model used by the live/full chat renderer. */
export function fetchTurnDetailModel(turnId: string, botId: string): Promise<TurnModel | null> {
  const cached = snapshotCache.get(turnId);
  if (cached) return cached;

  const pending = remember(turnId, (async () => {
    try {
      const response = await fetch(`/api/chat/turn-logs/${encodeURIComponent(turnId)}`, {
        cache: "no-store",
      });
      if (!response.ok) return null;
      const detail = (await response.json()) as TurnDetailPayload;
      const content = extractResponseTextFromTurnDetail(detail);
      const messageId = detail.trigger_message_id || `${turnId}-user`;
      const event: ToolCallEvent = {
        turn_id: detail.id || turnId,
        created_at: detail.created_at,
        model: detail.model,
        bot_id: botId,
        message_id: messageId,
        tool_calls: detail.tool_calls || [],
        responses: detail.responses,
        workers: detail.workers,
      };
      ingestLlmResponsesFromEvents([event]);
      ingestWorkersFromEvents(botId, [event]);
      const calls = mapToolEventsByMessageId([event])[messageId] || [];
      return buildTurnModel({ content, calls, streaming: false, botId });
    } catch {
      return null;
    }
  })());
  // Don't cache failures: a later read must retry the fetch.
  void pending.then((model) => {
    if (model === null && snapshotCache.get(turnId) === pending) snapshotCache.delete(turnId);
  });
  return pending;
}
