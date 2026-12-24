// TASK-3198: the Tasks timeline's turn rows stay live from turn_complete.
// The terminal event carries the turn-log list row (`turn_log`); these pure
// helpers turn it into a timeline row and merge it into the cached feed.

import type { TokenUsage } from "@/app/chat/messageTypes";

export interface TurnLogRow {
  id: string;
  created_at: string;
  model?: string;
  status?: string;
  latency_ms?: number;
  user_prompt?: string;
  /** Who wrote user_prompt: {entity_type, entity_id}; null or absent when unknown. */
  trigger_author?: unknown;
  response_preview?: string;
  response_tail?: string;
  tool_call_count?: number;
  token_usage?: Partial<TokenUsage> | null;
}

export type BotTurnRow = TurnLogRow & { _botId: string };

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** The event's row, or null when it carries none (an older publisher). */
export function turnRowFromEvent(botId: string, raw: unknown): BotTurnRow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id);
  const createdAt = str(r.created_at);
  if (!id || !createdAt) return null;
  return {
    _botId: botId, id, created_at: createdAt,
    model: str(r.model), status: str(r.status), latency_ms: num(r.latency_ms),
    user_prompt: str(r.user_prompt), trigger_author: r.trigger_author, response_preview: str(r.response_preview),
    response_tail: str(r.response_tail), tool_call_count: num(r.tool_call_count),
    token_usage: r.token_usage && typeof r.token_usage === "object" ? (r.token_usage as Partial<TokenUsage>) : null,
  };
}

/** Upsert one row, keeping each bot's newest `perBot` turns. */
export function mergeTurnRow(rows: readonly BotTurnRow[], row: BotTurnRow, perBot: number): BotTurnRow[] {
  const others = rows.filter((r) => r._botId !== row._botId);
  const mine = rows.filter((r) => r._botId === row._botId && r.id !== row.id);
  mine.push(row);
  mine.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return [...others, ...mine.slice(0, perBot)];
}
