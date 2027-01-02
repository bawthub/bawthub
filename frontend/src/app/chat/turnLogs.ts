/**
 * The one client for `/api/chat/turn-logs`: the row's shape, how to read rows,
 * what a row's status means, and how a finished row becomes the turn_complete
 * event this window missed. Reads return null when they fail, so a caller can
 * never mistake "could not ask" for "nothing is running".
 */
import type { TokenUsage, TurnCompaction } from "./messageTypes";
import type { ChangedFilesSummary } from "./changedFiles/types";
import { normalizeMessageAuthor, type MessageAuthor } from "./messageAuthor";
import { notePrivateSession } from "./threads/privateSessions";
import type { TurnCompleteEvent, UpstreamPhase } from "./unifiedEventTypes";

export interface TurnLogLifecycle {
  status?: string;
  ended_at?: string | null;
}

/** One turn-log row. The list and the exact-id read return the same turn but
 * not the same columns, so every field is optional. */
export interface TurnLogRecord extends TurnLogLifecycle {
  id?: string;
  bot_id?: string | null;
  user_id?: string | null;
  /** List rows carry it for running turns only. */
  session_id?: string | null;
  /** The turn belongs to a private conversation, `session_id`. */
  private?: boolean;
  /** TASK-3888: "side" for a side chat's turn. */
  lane?: string | null;
  created_at?: string;
  user_prompt?: string;
  trigger_message_id?: string | null;
  /** The trigger user message was hidden (ignored); history omits it on purpose. */
  trigger_hidden?: boolean;
  /** List only: the same for the reply. */
  reply_hidden?: boolean;
  /** List only: who wrote the trigger, as history and turn_start carry it. */
  trigger_author?: unknown;
  assistant_message_id?: string | null;
  /** TASK-269 lifecycle; "aborted" marks a user Stop (TASK-1267). */
  end_reason?: string | null;
  error_text?: string | null;
  /** Catalog alias of the model that ran this turn. */
  model?: string | null;
  token_usage?: TokenUsage | null;
  no_tools_recorded?: boolean | null;
  /** List only. TASK-661: files this turn changed (same shape as turn_complete's). */
  changed_files?: ChangedFilesSummary | null;
  /** List only: the reply's opening, cut short when `response_preview_truncated`. */
  response_preview?: string;
  response_preview_truncated?: boolean;
  /** Exact-id read only. */
  response?: unknown;
  response_text?: string | null;
  reasoning?: string | null;
  tool_calls?: unknown[] | null;
  /** List only, running turns: the user's messages the turn hasn't read yet. */
  waiting_steers?: { message_id: string; origin?: string | null; can_escalate?: boolean; can_cancel?: boolean }[] | null;
  /** Read-time snapshot of the last transient phase; never stored in turn logs. */
  live_phase?: {
    phase: UpstreamPhase;
    since: number;
    text: string;
    model?: string | null;
    context_tokens?: number | null;
    self_hosted?: boolean | null;
    compactions?: TurnCompaction[] | null;
  } | null;
}

/** The sender for a message rebuilt from its turn. Absent when the server
 * didn't say, so a later turn_start or history row can still name them. */
export function turnTriggerAuthor(turn: TurnLogRecord): MessageAuthor | undefined {
  return turn.trigger_author == null ? undefined : normalizeMessageAuthor(turn.trigger_author);
}

/** A cancellation request is still live until the server finalizes the turn. */
export function isPendingTurn(turn: TurnLogLifecycle): boolean {
  return !turn.ended_at && ["streaming", "pending", "running", "cancelling"].includes(turn.status ?? "");
}

/** Unknown/missing rows are not completion evidence. Keep their recovery alive. */
export function terminalTurnStatus(turn: TurnLogLifecycle): "completed" | "cancelled" | "timeout" | "error" | null {
  if (isPendingTurn(turn) || turn.status === "cancelling" || ("ended_at" in turn && !turn.ended_at)) return null;
  if (turn.status === "completed" || turn.status === "cancelled" || turn.status === "timeout" || turn.status === "error") return turn.status;
  // Turn logs use "ok"/"aborted"/"failed" while turn_complete uses
  // "completed"/"cancelled"/"error" (llm-bawt turn_abort.py maps the same way).
  if (turn.status === "ok") return "completed";
  if (turn.status === "aborted") return "cancelled";
  if (turn.status === "failed") return "error";
  return null;
}

/** Matching rows, or null when the read failed. */
export async function fetchTurnLogs(params: URLSearchParams, signal?: AbortSignal): Promise<TurnLogRecord[] | null> {
  try {
    const response = await fetch(`/api/chat/turn-logs?${params.toString()}`, { cache: "no-store", signal });
    if (!response.ok) return null;
    const payload = (await response.json()) as { turns?: TurnLogRecord[] };
    const turns = Array.isArray(payload?.turns) ? payload.turns : [];
    turns.forEach(notePrivateSession);
    return turns;
  } catch {
    return null;
  }
}

export type RunningTurnRow = TurnLogRecord & { id: string; bot_id: string };

/** Every turn the server says is still running, on any bot, or null when the
 *  read failed. No age limit: an unfinished turn can run for hours. */
export async function fetchRunningTurns(): Promise<RunningTurnRow[] | null> {
  const rows = await fetchTurnLogs(new URLSearchParams({ active_only: "true", limit: "200" }));
  return rows?.filter((row): row is RunningTurnRow => !!row.id && !!row.bot_id && !row.ended_at) ?? null;
}

/** One exact turn, or null when the read failed. */
export async function fetchTurnLog(turnId: string): Promise<TurnLogRecord | null> {
  try {
    const response = await fetch(`/api/chat/turn-logs/${encodeURIComponent(turnId)}`, { cache: "no-store" });
    if (!response.ok) return null;
    const turn = (await response.json()) as TurnLogRecord;
    notePrivateSession(turn);
    return turn;
  } catch {
    return null;
  }
}

/** The model of the bot's latest turn. */
export async function fetchLatestTurnModel(botId: string): Promise<string | null> {
  const turns = await fetchTurnLogs(new URLSearchParams({ bot_id: botId, limit: "1" }));
  return turns?.[0]?.model ?? null;
}

/**
 * The turn_complete a finished row stands for, or null while the row doesn't
 * prove the turn ended. `known` is what this window already learned about the
 * turn; it wins over the row, which can omit the session.
 */
export function turnLogToCompletion(
  turn: TurnLogRecord,
  botId: string,
  known: { userId?: string | null; sessionId?: string | null; assistantMessageId?: string | null } = {},
): TurnCompleteEvent | null {
  const status = terminalTurnStatus(turn);
  if (!turn.id || !status) return null;
  // The exact-id read holds the whole reply, and it goes with the event: a turn's
  // row ends a moment before history has its reply (TASK-4160). A list row has
  // only a preview, which never stands in for a completed turn's reply; a failed
  // turn's says what went wrong.
  const whole = typeof turn.response === "string" ? turn.response : "";
  const saved = whole || (status === "completed" || turn.response_preview_truncated ? "" : turn.response_preview);
  const endedAt = turn.ended_at ? Date.parse(turn.ended_at) : NaN;
  return {
    _type: "turn_complete",
    bot_id: botId,
    turn_id: turn.id,
    user_id: known.userId || turn.user_id || "",
    session_id: known.sessionId ?? turn.session_id ?? null,
    assistant_message_id: known.assistantMessageId ?? turn.assistant_message_id ?? null,
    status,
    ts: (Number.isFinite(endedAt) ? endedAt : Date.now()) / 1000,
    ...(turn.lane ? { lane: turn.lane } : {}),
    ...(turn.end_reason ? { end_reason: turn.end_reason } : {}),
    ...(turn.error_text ? { error_text: turn.error_text } : {}),
    from_saved_row: true,
    ...(saved ? { response_text: saved } : {}),
    ...(turn.model ? { model: turn.model } : {}),
    ...(turn.token_usage ? { token_usage: turn.token_usage } : {}),
    ...(turn.changed_files ? { changed_files: turn.changed_files } : {}),
    ...(turn.no_tools_recorded ? { no_tools_recorded: true } : {}),
  };
}
