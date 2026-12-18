/**
 * bots_list_available (TASK-1757): who is free, who is working, and what is
 * queued or waiting on approval, parsed into a view model. React-free.
 *
 * Two shapes (TASK-2595): the default compact row (llm-bawt `_compact_bot`,
 * TASK-2249) puts `turn`, `last_turn`, `queued`, `gated`, `location`… at the
 * top level with task refs as strings and empty fields left out;
 * `detail: "full"` nests them under `state` with task objects.
 */

import { asRecord, finishedResult, num, plural, records, str, unwrapToolResult, type Json } from "./parse";

export interface BotAvailability {
  slug: string;
  name?: string;
  tags: string[];
  provider?: string;
  model?: string;
  quota?: string;
  sameProvider: boolean;
  /** Turn kind when requested: idle, executing, reserved or ambiguous. */
  turn?: string;
  turnStartedAt?: string;
  turnTask?: string;
  turnTaskTitle?: string;
  lastEndedAt?: string;
  lastTask?: string;
  lastTaskTitle?: string;
  queued: number;
  pendingApprovals: number;
  /** null: the gate could not be read, never "not gated". */
  gated: boolean | null;
  /** The gate's mode, owner and reason, when gated. */
  gate?: string;
  location?: string;
  promptStale: boolean;
  /** false: not steerable; null: unknown; undefined: steerable or not reported. */
  steerable?: boolean | null;
  /** State sources the backend could not read. */
  unavailable: string[];
}

export interface BotsView {
  bots: BotAvailability[];
  /** Rows the card couldn't read; they stay visible under Raw. */
  unreadable?: number;
}

const WORKING_TURNS = new Set(["executing", "reserved", "ambiguous"]);

/** A known non-idle turn; a missing or unrecognized state is not counted as working. */
export const botWorking = (bot: BotAvailability) => bot.turn !== undefined && WORKING_TURNS.has(bot.turn);

function strings(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value] : [];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function count(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  return num(value) ?? num(asRecord(value)?.count) ?? 0;
}

/** Compact rows carry the task ref; full rows `{task_ref, title, source}`. */
function taskOf(value: unknown): { ref?: string; title?: string } {
  const task = asRecord(value);
  return task ? { ref: str(task.task_ref), title: str(task.title) } : { ref: str(value) };
}

/** Same wording as the compact row's `location` (llm-bawt `_compact_bot`). */
function locationOf(value: unknown): string | undefined {
  if (typeof value === "string") return str(value);
  const loc = asRecord(value);
  if (!loc) return undefined;
  const house = str(loc.house);
  const runtime = str(loc.runtime);
  if (house && loc.house_live !== true) {
    return `${runtime ?? "house"} (${house} ${loc.house_live === false ? "down" : "lease unknown"})`;
  }
  return house ?? runtime;
}

function gateOf(value: unknown): string | undefined {
  const gate = asRecord(value);
  if (!gate) return undefined;
  return [str(gate.mode), str(gate.owner_kind), str(gate.reason)].filter(Boolean).join(" · ") || undefined;
}

function botShape(raw: Json): BotAvailability | null {
  const slug = str(raw.slug);
  if (!slug) return null;
  const state = asRecord(raw.state);
  // Full rows nest live state under `state`; compact rows keep it on the row.
  const live: Json = state ?? raw;
  const turn = asRecord(live.turn);
  const last = asRecord(live.last_turn);
  const turnTask = taskOf(turn?.task);
  const lastTask = taskOf(last?.task);
  const gated = state ? (state.gated === undefined ? false : state.gated) : ("gated" in raw ? raw.gated : false);
  const steer = state ? state.steerable : raw.steerable;
  const session = asRecord(state?.session);
  return {
    slug,
    name: str(raw.name),
    tags: strings(raw.tags),
    provider: str(raw.provider),
    model: str(raw.model),
    quota: str(raw.quota),
    sameProvider: raw.same_provider_as_caller === true,
    turn: str(turn?.kind),
    turnStartedAt: str(turn?.started_at),
    turnTask: turnTask.ref,
    turnTaskTitle: turnTask.title,
    lastEndedAt: str(last?.ended_at),
    lastTask: lastTask.ref,
    lastTaskTitle: lastTask.title,
    queued: state ? count(state.queued_deliveries) : count(raw.queued),
    pendingApprovals: count(live.pending_approvals),
    gated: gated === true ? true : gated === null ? null : false,
    gate: gateOf(live.gate),
    location: locationOf(state ? state.location : raw.location),
    promptStale: state ? !!session?.prompt_stale : raw.prompt_stale === true,
    steerable: steer === false ? false : steer === null && (state ? "steerable" in state : "steerable" in raw) ? null : undefined,
    unavailable: strings(live.unavailable),
  };
}

function listShape(value: unknown): BotsView | null {
  const items = Array.isArray(value) ? value : asRecord(value)?.result;
  if (!Array.isArray(items)) return null;
  // One unreadable row is counted, not allowed to blank the whole card.
  const bots: BotAvailability[] = [];
  for (const row of records(items)) {
    const bot = botShape(row);
    if (bot) bots.push(bot);
  }
  const unreadable = items.length - bots.length;
  if (bots.length === 0 && unreadable > 0) return null;
  return { bots, unreadable };
}

export const parseBotsAvailable = (raw: unknown) => unwrapToolResult(raw, listShape);

export function botsAvailableSummary(call: { status?: string; error?: boolean; result?: unknown }): string | null {
  const view = finishedResult(call, parseBotsAvailable);
  if (!view) return null;
  const { bots } = view;
  const working = bots.filter(botWorking).length;
  const turnSummary = working > 0 ? `${working} working` : bots.length > 0 && bots.every((bot) => bot.turn === "idle") ? "all idle" : null;
  return [plural(bots.length, "bot"), turnSummary].filter(Boolean).join(" · ");
}
