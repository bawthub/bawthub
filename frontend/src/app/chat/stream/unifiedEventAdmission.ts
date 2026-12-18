/**
 * Single admission gate for unified SSE events (TASK-1095).
 *
 * Runs BEFORE any logging, store write, or render work in
 * `dispatchUnifiedEvent`. Nothing the server sends — a retry storm replaying a
 * whole run stream, a re-attach, a bug — may cost the browser more than a Map
 * lookup per event. Three layers, cheapest first:
 *
 *   1. Terminal-turn projection drop — once a turn has an authoritative
 *      completion, live-only projections cannot revive it.
 *   2. Replay dedupe — replayed run-stream events carry a fresh `ts` but the
 *      same identity. Re-applying an identical tool/sub-agent/file/delta event
 *      is a no-op at best, so the duplicate is dropped by identity key.
 *   3. Flood breaker — per-turn and global per-second budgets for non-lifecycle
 *      events. Lifecycle events (turn_start/turn_complete/approvals/…) are never
 *      rate-limited: they are rare and authoritative, and history reconcile on
 *      turn_complete repairs any projection the breaker shed (turnWasShed).
 */

/** Live-only projections that must not revive a turn after its completion. */
const TERMINAL_PROJECTIONS = new Set([
  "text_delta", "reasoning_delta", "turn_usage", "upstream_status",
  "tool_await_result", "tool_approval_required", "subagent_started", "subagent_progress",
]);

/** Events the breaker may shed. Everything else is lifecycle and always admitted. */
const DELTA_TYPES = new Set(["text_delta", "reasoning_delta"]);
const SHEDDABLE_TYPES = new Set([
  "tool_event", "subagent_started", "subagent_progress", "subagent_done",
  "file_changed", "turn_usage", "upstream_status", ...DELTA_TYPES,
]);

export const ADMISSION_LIMITS = {
  seenKeys: 4096,
  windowMs: 1000,
  /** Real turns emit a handful of tool/sub-agent events per second. */
  perTurnEvents: 120,
  /** Token deltas are legitimately chatty; still bounded. */
  perTurnDeltas: 800,
  globalEvents: 1500,
} as const;

type Rec = Record<string, unknown>;

const seen = new Map<string, true>();
let windowStart = 0;
let globalCount = 0;
const turnCounts = new Map<string, number>();
const shedCounts = new Map<string, number>();

function str(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

/** Identity of an event whose repeat is a pure replay; null = never dedupe. */
export function replayIdentity(data: Rec): string | null {
  const type = str(data._type);
  const scope = `${type}|${str(data.bot_id)}|${str(data.turn_id)}|`;
  switch (type) {
    case "tool_event": {
      const id = str(data.tool_use_id) || str(data.call_id);
      // A pending tool_start (empty args) shares its call's id with the real
      // tool_start that fills it in, so the two must not dedupe each other.
      const event = data.pending ? `${str(data.event)}:pending` : str(data.event);
      return id ? `${scope}${event}|${id}` : null;
    }
    case "subagent_started":
    case "subagent_done":
      return data.task_id ? `${scope}${str(data.task_id)}|${str(data.tool_use_id)}` : null;
    case "subagent_progress":
      // Progress is monotonic (usage grows, last tool changes); an identical
      // payload carries no new information.
      return data.task_id
        ? `${scope}${str(data.task_id)}|${str(data.tool_use_id)}|${str(data.last_tool_name)}|${str(data.status)}|${JSON.stringify(data.usage ?? null)}`
        : null;
    case "file_changed": {
      const file = (data.file ?? {}) as Rec;
      return data.tool_use_id ? `${scope}${str(data.tool_use_id)}|${str(file.path)}` : null;
    }
    case "text_delta":
      return typeof data.text_offset === "number" ? `${scope}${data.text_offset}|${str(data.delta)}` : null;
    case "reasoning_delta":
      return typeof data.reasoning_offset === "number" ? `${scope}${data.reasoning_offset}|${str(data.delta)}` : null;
    default:
      return null;
  }
}

function rememberOnce(key: string): boolean {
  if (seen.has(key)) return false;
  seen.set(key, true);
  if (seen.size > ADMISSION_LIMITS.seenKeys) {
    const oldest = seen.keys().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return true;
}

function reportShed(now: number): void {
  if (shedCounts.size === 0) return;
  const summary = Object.fromEntries(shedCounts);
  shedCounts.clear();
  console.warn("[sse-flood] shed events over budget in the last window", { windowStartedAt: now, shed: summary });
}

function withinBudget(type: string, turnKey: string, now: number): boolean {
  if (now - windowStart >= ADMISSION_LIMITS.windowMs) {
    reportShed(windowStart);
    windowStart = now;
    globalCount = 0;
    turnCounts.clear();
  }
  const bucket = `${turnKey}|${DELTA_TYPES.has(type) ? "delta" : "event"}`;
  const limit = DELTA_TYPES.has(type) ? ADMISSION_LIMITS.perTurnDeltas : ADMISSION_LIMITS.perTurnEvents;
  const count = (turnCounts.get(bucket) ?? 0) + 1;
  turnCounts.set(bucket, count);
  // Only admitted events spend the global budget, so one runaway turn that is
  // already being shed cannot starve every other bot's turn.
  if (count <= limit && globalCount < ADMISSION_LIMITS.globalEvents) {
    globalCount += 1;
    return true;
  }
  shedCounts.set(turnKey, (shedCounts.get(turnKey) ?? 0) + 1);
  rememberShedTurn(turnKey);
  return false;
}

/**
 * TASK-3178: turns that lost any event to the breaker. Their terminal text
 * alone can't prove the reply whole (reasoning or tool rows may be missing),
 * so turn end recovers them from history. Bounded, oldest first out.
 */
const SHED_TURNS_MAX = 256;
const shedTurns = new Set<string>();

function rememberShedTurn(turnKey: string): void {
  shedTurns.delete(turnKey);
  shedTurns.add(turnKey);
  if (shedTurns.size > SHED_TURNS_MAX) shedTurns.delete(shedTurns.values().next().value as string);
}

/** Whether the breaker shed any live event of this turn. */
export function turnWasShed(botId: string, turnId: string): boolean {
  return shedTurns.has(`${botId}:${turnId}`);
}

/**
 * Long-gap catch-up skip (TASK-2029). After a resume gap long enough to trigger
 * the authoritative history reload, the server still replays every missed
 * event from the window's stored cursor. Those projections are already
 * covered by the reload (finished turns), active-turn hydration (running
 * turns) and approval hydration, so re-rendering them only animates the
 * backlog. Drop replayed sheddable projections until the first live event;
 * replayed lifecycle events stay admitted. The replay is bounded by the tail
 * captured at connect, before the history fetch, so nothing live is skipped.
 */
let skipReplayedProjections = false;

/** Set from every stream hello: true past the replay window, else false. */
export function setLongGapCatchup(active: boolean): void {
  skipReplayedProjections = active;
}

function skipsCatchup(rec: Rec, type: string): boolean {
  if (!skipReplayedProjections) return false;
  if (rec.replayed !== true) {
    skipReplayedProjections = false;
    return false;
  }
  return SHEDDABLE_TYPES.has(type);
}

/**
 * Decide whether a parsed unified event may be processed at all.
 * `completed(botId, turnId)` reports an authoritative terminal record.
 */
export function admitUnifiedEvent(
  data: unknown,
  completed: (botId: string, turnId: string) => boolean,
  now: number = Date.now(),
): boolean {
  if (!data || typeof data !== "object") return true;
  const rec = data as Rec;
  const type = str(rec._type);
  const botId = str(rec.bot_id);
  const turnId = str(rec.turn_id);
  if (skipsCatchup(rec, type)) return false;
  if (TERMINAL_PROJECTIONS.has(type) && completed(botId, turnId)) return false;
  if (!SHEDDABLE_TYPES.has(type)) return true;
  const identity = replayIdentity(rec);
  if (identity !== null && !rememberOnce(identity)) return false;
  // A cursor replay is bounded by the replay window and has no reload behind
  // it, so the per-second breaker must not shed it (dedupe above still runs).
  if (rec.replayed === true) return true;
  return withinBudget(type, `${botId}:${turnId}`, now);
}

export function __resetUnifiedEventAdmissionForTests(): void {
  seen.clear();
  turnCounts.clear();
  shedCounts.clear();
  windowStart = 0;
  globalCount = 0;
  skipReplayedProjections = false;
}
