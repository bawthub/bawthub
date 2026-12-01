/**
 * tool_calls, activity_get and initiative_state (TASK-2620), parsed into view
 * models plus a header summary each. React-free.
 */

import { normalizeToolName } from "../toolPresentation";
import { requestSummary } from "./requestSummary";
import { asRecord, clip, everyRow, finishedResult, humanize, list, num, plural, records, str, toolArgs, unwrapToolResult, type Json } from "./parse";

type Call = { status?: string; error?: boolean; result?: unknown; arguments?: unknown };

export function duration(ms?: number): string | undefined {
  if (ms == null) return undefined;
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/* ─── tool_calls ─────────────────────────────────────── */

export interface TraceCall {
  id: string;
  at?: string;
  tool: string;
  args?: string;
  error: boolean;
  durationMs?: number;
  resultChars?: number;
  approval?: string;
}

export interface TraceTurn { bot?: string; turnId?: string; calls: TraceCall[] }

export type ToolCallsView =
  | { kind: "turns"; turns: TraceTurn[]; more: boolean; partial: boolean }
  | { kind: "one"; bot?: string; turnId?: string; call: TraceCall; resultUnavailable?: string; result?: { text: string; truncated: boolean; totalChars?: number } }
  | { kind: "unavailable"; reason: string; field?: string; accepted: string[] }
  | { kind: "not_found" };

/** The stored argument preview: `{value}` (a clipped object) or `{text}` (raw JSON text). */
function argsPreview(raw: unknown): string | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const text = str(record.text);
  if (text) return clip(text, 200);
  return record.value === undefined ? undefined : requestSummary(record.value);
}

function traceCall(raw: Json): TraceCall | null {
  const id = num(raw.id) ?? str(raw.id);
  const tool = str(raw.tool);
  if (id == null || !tool) return null;
  const approval = asRecord(raw.approval);
  return {
    id: String(id),
    at: str(raw.at),
    tool: normalizeToolName(tool),
    args: argsPreview(raw.args),
    error: raw.is_error === true,
    durationMs: num(raw.duration_ms),
    resultChars: num(raw.result_chars),
    approval: str(raw.approval) ?? str(approval?.status),
  };
}

export const parseToolCalls = (raw: unknown) => unwrapToolResult(raw, (value): ToolCallsView | null => {
  const record = asRecord(value);
  const status = str(record?.status);
  if (!record || !status) return null;
  if (status === "not_found") return { kind: "not_found" };
  if (status === "unavailable") {
    return { kind: "unavailable", reason: str(record.reason) ?? "unavailable", field: str(record.field),
      accepted: list(record.accepted).filter((item): item is string => typeof item === "string") };
  }
  // `no_match` is a normal empty lookup: no turns, nothing failed.
  if (status === "no_match" && Array.isArray(record.turns) && record.turns.length === 0) return { kind: "turns", turns: [], more: false, partial: false };
  if (status !== "ok") return null;
  if (Array.isArray(record.turns)) {
    const turns = everyRow(record.turns, (turn): TraceTurn | null => {
      const calls = everyRow(turn.calls, traceCall);
      return calls ? { bot: str(turn.bot), turnId: str(turn.turn_id), calls } : null;
    });
    return turns ? { kind: "turns", turns, more: record.next != null, partial: record.partial_turns === true } : null;
  }
  const one = asRecord(record.call);
  const call = one ? traceCall(one) : null;
  if (!call) return null;
  const result = asRecord(record.result);
  const text = typeof result?.text === "string" ? result.text : undefined;
  // The call was found but its stored result could not be read back.
  const resultUnavailable = str(result?.status) === "unavailable" ? str(result?.reason) ?? "unavailable" : undefined;
  return {
    kind: "one", bot: str(record.bot), turnId: str(record.turn_id), call, resultUnavailable,
    result: text === undefined ? undefined : { text, truncated: result?.truncated === true || result?.complete === false, totalChars: num(result?.total_chars) },
  };
});

export function toolCallsSummary(call: Call): string | null {
  const view = finishedResult(call, parseToolCalls);
  if (!view) return null;
  if (view.kind === "not_found") return "Call not found";
  if (view.kind === "unavailable") return `Unavailable: ${humanize(view.reason)}${view.field ? ` (${view.field})` : ""}`;
  if (view.kind === "one") {
    return [view.call.tool, view.bot, view.call.error ? "error" : null, duration(view.call.durationMs),
      view.resultUnavailable ? "result unavailable" : null].filter(Boolean).join(" · ");
  }
  const calls = view.turns.reduce((total, turn) => total + turn.calls.length, 0);
  if (!calls) return "No matching calls";
  const errors = view.turns.reduce((total, turn) => total + turn.calls.filter((c) => c.error).length, 0);
  return [`${plural(calls, "call")} in ${plural(view.turns.length, "turn")}`, errors ? plural(errors, "error") : null, view.more ? "more available" : null]
    .filter(Boolean).join(" · ");
}

/* ─── activity_get ───────────────────────────────────── */

export interface ActivityRow {
  id: string;
  label: string;
  detail?: string;
  actor?: string;
  actorIsBot: boolean;
  at?: string;
  task?: string;
  taskTitle?: string;
}

/** `imageUrls` → "image urls". */
function fieldName(value: string): string {
  return value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
}

function activityText(type: string, meta: Json | null): { label: string; detail?: string } {
  const kind = type.replace(/^(task|project|step)\./, "");
  switch (kind) {
    case "status_changed": {
      const from = str(meta?.from);
      const to = str(meta?.to);
      return { label: "Status changed", detail: to ? `${from ? `${humanize(from)} → ` : ""}${humanize(to)}` : undefined };
    }
    case "updated": {
      const fields = records(meta?.changes).map((change) => str(change.field)).filter((f): f is string => !!f).map(fieldName);
      return { label: "Updated", detail: fields.length ? fields.join(", ") : undefined };
    }
    case "review_added": {
      const verdict = str(meta?.verdict);
      const findings = num(meta?.findings);
      const round = num(meta?.round);
      return { label: "Review added", detail: [verdict ? humanize(verdict) : null, findings != null ? plural(findings, "finding") : null, round ? `round ${round}` : null].filter(Boolean).join(" · ") || undefined };
    }
    case "assigned": {
      const bot = str(meta?.botId) ?? str(meta?.bot_id);
      return { label: "Assigned", detail: bot ? `to ${bot}` : undefined };
    }
    default:
      return { label: humanize(kind) };
  }
}

function activityRow(raw: Json): ActivityRow | null {
  const id = str(raw.id);
  const type = str(raw.type);
  if (!id || !type) return null;
  const task = asRecord(raw.task);
  const actorType = str(raw.actorType);
  return {
    id,
    ...activityText(type, asRecord(raw.meta)),
    actor: str(raw.actorId) ?? (actorType ? humanize(actorType) : undefined),
    actorIsBot: actorType === "bot" && !!str(raw.actorId),
    at: str(raw.createdAt),
    task: str(raw.task) ?? str(task?.shortId),
    taskTitle: str(task?.title),
  };
}

export interface ActivityView { rows: ActivityRow[]; total?: number; more: boolean }

export const parseActivity = (raw: unknown) => unwrapToolResult(raw, (value): ActivityView | null => {
  const record = asRecord(value);
  if (!record || !Array.isArray(record.activities)) return null;
  const total = num(record.total);
  const offset = num(record.offset) ?? 0;
  const rows = everyRow(record.activities, activityRow);
  if (!rows) return null;
  return { rows, total, more: str(record.next_cursor) != null || (total != null && offset + rows.length < total) };
});

export function activitySummary(call: Call): string | null {
  const view = finishedResult(call, parseActivity);
  if (!view) return null;
  if (!view.rows.length) return "No activity";
  const count = view.total != null && view.total > view.rows.length ? `${view.rows.length} of ${view.total} events` : plural(view.rows.length, "event");
  const tasks = new Set(view.rows.map((row) => row.task).filter(Boolean));
  return [count, tasks.size === 1 ? [...tasks][0] : null].filter(Boolean).join(" · ");
}

/* ─── initiative_state ───────────────────────────────── */

export interface InitiativeView {
  action: string;
  error?: string;
  objective?: string;
  acceptance?: string;
  nextAction?: string;
  taskRef?: string;
  generation?: number;
  leaseOwner?: string;
  leaseExpiresAt?: string;
  evidence: string[];
  blockers: string[];
  callbacks: string[];
  uncertainty?: string;
  leaseIssued: boolean;
  /** Paused by a hold: the next action is not ready to run. */
  hold?: { at?: string; by?: string; reason?: string };
  /** Paused until a quota, approval or failure clears. */
  defer?: { reason: string; until?: string; ref?: string };
  /** A refusal because the initiative is held or deferred. */
  errorCode?: string;
}

function pauseState(record: Json): Pick<InitiativeView, "hold" | "defer"> {
  const heldAt = str(record.heldAt);
  const holdReason = str(record.holdReason);
  const deferReason = str(record.deferReason);
  return {
    hold: heldAt || holdReason ? { at: heldAt, by: str(record.heldBy), reason: holdReason } : undefined,
    defer: deferReason ? { reason: deferReason, until: str(record.deferUntil), ref: str(record.deferRef) } : undefined,
  };
}

function itemText(item: unknown): string | undefined {
  if (typeof item === "string") return item.trim() || undefined;
  const record = asRecord(item);
  if (!record) return undefined;
  return str(record.text) ?? str(record.summary) ?? str(record.description) ?? str(record.reason) ?? str(record.kind) ?? str(record.id);
}

const texts = (value: unknown) => list(value).map(itemText).filter((text): text is string => text !== undefined);

export function parseInitiative(raw: unknown, args?: unknown): InitiativeView | null {
  const action = str(toolArgs(args).action) ?? "get";
  return unwrapToolResult(raw, (value) => {
    const record = asRecord(value);
    if (!record) return null;
    const error = str(record.error);
    if (error && !record.state) {
      return { action, error, errorCode: str(record.code), evidence: [], blockers: [], callbacks: [], leaseIssued: false, ...pauseState(record) };
    }
    const state = asRecord(record.state);
    if (!state || !("generation" in state || "objective" in state)) return null;
    return {
      action,
      objective: str(state.objective),
      acceptance: str(state.acceptanceCriteria),
      nextAction: str(state.nextAction),
      taskRef: str(state.currentTaskRef),
      generation: num(state.generation),
      leaseOwner: str(state.leaseOwner),
      leaseExpiresAt: str(state.leaseExpiresAt),
      evidence: texts(state.completedEvidence),
      blockers: texts(state.blockers),
      callbacks: texts(state.pendingCallbacks),
      uncertainty: itemText(state.unresolvedUncertainty),
      leaseIssued: !!str(record.leaseToken),
      ...pauseState(state),
    };
  });
}

export function initiativeSummary(call: Call): string | null {
  const view = finishedResult(call, (raw) => parseInitiative(raw, call.arguments));
  if (!view) return null;
  if (view.error) return [view.hold ? "Held" : view.defer ? `Deferred: ${view.defer.reason}` : null, clip(view.error, 70)].filter(Boolean).join(" · ");
  return [humanize(view.action), view.hold ? "held" : view.defer ? `deferred: ${view.defer.reason}` : null, view.taskRef, view.generation != null ? `generation ${view.generation}` : null,
    view.leaseOwner ? `lease ${view.leaseOwner}` : null].filter(Boolean).join(" · ");
}
