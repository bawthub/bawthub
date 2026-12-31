/**
 * Which card each bot's turns work on, as llm-bawt resolves it (GET
 * /v1/turn-tasks). Every read answers null when llm-bawt can't be read:
 * unknown is not idle.
 */
import type { FleetBotTask } from "@/lib/wire/tasks";
import { llmFetch } from "./llmFetch";

export const SHORT_ID_RE = /^TASK-(\d+)$/i;

export interface TurnTask {
  turn_id: string;
  bot_id: string;
  task_ref: string;
  source: FleetBotTask["source"];
  started_at: string | null;
  ended_at: string | null;
}

/** Where to ask; the installation's llm-bawt by default. Tests pass their own. */
export interface LlmTarget {
  llmUrl?: string;
  fetchImpl?: typeof fetch;
}

/** One spelling per card: `TASK-N` for any case of it, a cuid as given. */
export function canonicalRef(ref: string): string {
  const match = SHORT_ID_RE.exec(ref.trim());
  return match ? `TASK-${Number(match[1])}` : ref.trim();
}

/** One bounded llm-bawt read as JSON; null when it can't be read. */
async function readLlm<T>(path: string, query: URLSearchParams, target: LlmTarget = {}): Promise<T | null> {
  try {
    const res = await llmFetch(null, `${target.llmUrl?.replace(/\/+$/, "") ?? ""}${path}?${query}`, {
      timeoutMs: 5000, fetchImpl: target.fetchImpl,
    });
    return res.ok ? await res.json() as T : null;
  } catch {
    return null;
  }
}

export async function fetchTurnTasks(hours: number, bot?: string, target?: LlmTarget): Promise<TurnTask[] | null> {
  const query = new URLSearchParams({ hours: String(hours) });
  if (bot) query.set("bot", bot);
  const body = await readLlm<{ turns?: unknown }>("/v1/turn-tasks", query, target);
  return Array.isArray(body?.turns) ? body.turns as TurnTask[] : null;
}

/**
 * Bots with an executing turn, task-attributed or not (TASK-1597): the task
 * feed drops turns whose task couldn't be resolved, so it can't say a bot is
 * idle. null when unknown (unreadable or more rows than one page).
 */
export async function fetchRunningTurns(bot?: string, target?: LlmTarget): Promise<{ id?: string; bot_id?: string }[] | null> {
  const query = new URLSearchParams({ active_only: "true", limit: bot ? "16" : "200" });
  if (bot) query.set("bot_id", bot);
  const body = await readLlm<{ turns?: unknown; total_count?: unknown }>("/v1/turn-logs", query, target);
  if (!Array.isArray(body?.turns)) return null;
  if (typeof body.total_count === "number" && body.total_count > body.turns.length) return null;
  return body.turns as { id?: string; bot_id?: string }[];
}

/**
 * The card this bot's executing turn is on, and whether that could be read.
 * Only an explicit link or the delivery that started the turn counts: a
 * mutation or a lone assignment is attribution for the fleet strip, not proof
 * of current work.
 */
export async function runningTurnCard(bot: string, target?: LlmTarget): Promise<{ ref: string | null; known: boolean }> {
  const [turns, running] = await Promise.all([
    // The resolver includes all open turns regardless of the historical window.
    fetchTurnTasks(1, bot, target),
    fetchRunningTurns(bot, target),
  ]);
  const runningIds = new Set(running?.filter((row) => row.bot_id === bot).map((row) => row.id));
  const turn = turns?.find((row) => row.bot_id === bot && row.ended_at === null && runningIds.has(row.turn_id) &&
    (row.source === "association" || row.source === "delivery"));
  return { ref: turn?.task_ref ? canonicalRef(turn.task_ref) : null, known: turns !== null && running !== null };
}
