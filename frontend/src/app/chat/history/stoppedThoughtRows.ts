/**
 * TASK-1267: restore a stopped turn's thought-only bubble on reload.
 *
 * A turn stopped before any answer text keeps its reasoning only on the turn
 * log. llm-bawt persists no assistant history row for it, because an empty
 * assistant message must never enter the model transcript. The bubble the user
 * saw live therefore vanished on reload. This projects it back from the turn
 * log as a display-only row, keyed by the server's canonical assistant UUID
 * (so a live copy upsert-merges with it) and anchored to its exact visible
 * trigger message. That anchor rule makes it safe in selected threads too:
 * it never imports a turn whose prompt is not already on screen.
 */
import type { Message } from "../messageTypes";
import { isStoppedTurn } from "../turns/turnFallbackCommit";
import type { TurnLogRecord } from "./turnLogMessages";
import { normalizePersistedUsage } from "./normalize";

export type FetchTurnReasoning = (turnId: string) => Promise<string | null>;

export async function fetchTurnLogReasoning(turnId: string): Promise<string | null> {
  try {
    const response = await fetch(`/api/chat/turn-logs/${encodeURIComponent(turnId)}`, { cache: "no-store" });
    if (!response.ok) return null;
    const detail = (await response.json()) as { reasoning?: unknown };
    return typeof detail.reasoning === "string" && detail.reasoning.trim() ? detail.reasoning.trim() : null;
  } catch {
    return null;
  }
}

/** Ended, stopped, answer-less turns whose trigger is visible and whose
 * assistant row is missing. Only these need a reasoning fetch. */
export function stoppedThoughtCandidates(messages: readonly Message[], turns: readonly TurnLogRecord[]): TurnLogRecord[] {
  const ids = new Set(messages.map((m) => m.id).filter((id): id is string => !!id));
  return turns.filter((turn) =>
    !!turn.id && !!turn.ended_at && isStoppedTurn(turn) &&
    !(turn.response_preview || "").trim() &&
    !!turn.assistant_message_id && !ids.has(turn.assistant_message_id) &&
    !!turn.trigger_message_id && ids.has(turn.trigger_message_id),
  );
}

export async function addStoppedThoughtRows(
  messages: Message[],
  turns: readonly TurnLogRecord[],
  fetchReasoning: FetchTurnReasoning = fetchTurnLogReasoning,
): Promise<Message[]> {
  const candidates = stoppedThoughtCandidates(messages, turns);
  if (candidates.length === 0) return messages;
  const rows = await Promise.all(candidates.map(async (turn): Promise<Message | null> => {
    const reasoning = await fetchReasoning(turn.id!);
    if (!reasoning) return null;
    const usage = normalizePersistedUsage(turn.token_usage);
    return {
      id: turn.assistant_message_id!,
      role: "assistant",
      content: "",
      reasoning,
      stopped: true,
      replyToMessageId: turn.trigger_message_id!,
      timestamp: turn.ended_at ?? turn.created_at,
      completedAt: turn.ended_at ?? turn.created_at,
      ...(turn.model ? { model: turn.model } : {}),
      ...(usage ? { tokenUsage: usage } : {}),
      animate: false,
    };
  }));
  let next = messages;
  for (const row of rows) {
    if (!row) continue;
    // Directly after its trigger, past any rows already answering that trigger.
    const trigger = next.findIndex((m) => m.id === row.replyToMessageId);
    let at = trigger + 1;
    while (at < next.length && next[at].role !== "user") at++;
    next = [...next.slice(0, at), row, ...next.slice(at)];
  }
  return next;
}
