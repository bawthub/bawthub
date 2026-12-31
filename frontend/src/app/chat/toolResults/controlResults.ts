/**
 * Deliveries list/get, wake-ups, ops catalog, ops approvals and self_house
 * (TASK-2620), parsed into view models plus a header summary each.
 * React-free.
 */

import { cronText, dayAndTimeHere } from "@/lib/comingUp";
import { asRecord, clip, everyRow, finishedResult, humanize, list, num, plural, str, toolArgs, unwrapToolResult, type Json } from "./parse";

type Call = { status?: string; error?: boolean; result?: unknown; arguments?: unknown };

/* ─── Deliveries ─────────────────────────────────────── */

export interface DeliveryRow {
  id: string;
  status: string;
  sender?: string;
  target?: string;
  taskId?: string;
  attempts?: string;
  at?: string;
  preview?: string;
  error?: string;
  kind?: string;
}

function deliveryRow(raw: Json): DeliveryRow | null {
  const id = str(raw.delivery_id);
  const status = str(raw.status);
  if (!id || !status) return null;
  const attempt = num(raw.attempt_count);
  const max = num(raw.max_attempts);
  return {
    id,
    status,
    sender: str(raw.sender_bot_id),
    target: str(raw.target_bot_id),
    taskId: str(raw.task_id),
    attempts: str(raw.attempts) ?? (attempt != null && max != null ? `${attempt}/${max}` : undefined),
    at: str(raw.delivered_at) ?? str(raw.updated_at) ?? str(raw.created_at),
    preview: str(raw.preview) ?? str(raw.message) ?? str(raw.content_preview),
    error: str(raw.last_error) ?? str(raw.error),
    kind: str(raw.message_kind),
  };
}

export interface DeliveryListView { rows: DeliveryRow[]; total?: number }

function deliveryListShape(value: unknown): DeliveryListView | null {
  const raw = asRecord(value);
  if (!raw || !Array.isArray(raw.deliveries)) return null;
  const rows = everyRow(raw.deliveries, deliveryRow);
  return rows ? { rows, total: num(raw.total) } : null;
}

export const parseDeliveryList = (raw: unknown) => unwrapToolResult(raw, deliveryListShape);
export const parseDeliveryGet = (raw: unknown) => unwrapToolResult(raw, (value) => {
  const record = asRecord(value);
  return record && !Array.isArray(record.deliveries) ? deliveryRow(record) : null;
});

/** The producer's in-flight set (QUEUED, STEERING, DISPATCHING), plus retry states. */
const IN_FLIGHT = /queued|steering|pending|dispatch|running|retry/i;
const FAILED = /fail|dead|cancel|expired|reject/i;

export function deliveryTone(status: string): "good" | "bad" | "wait" {
  return FAILED.test(status) ? "bad" : /delivered|done|complete/i.test(status) ? "good" : "wait";
}

export function deliveryListSummary(call: Call): string | null {
  const view = finishedResult(call, parseDeliveryList);
  if (!view) return null;
  if (view.rows.length === 0) return "No deliveries";
  const inFlight = view.rows.filter((r) => IN_FLIGHT.test(r.status)).length;
  const failed = view.rows.filter((r) => FAILED.test(r.status)).length;
  const shown = view.total != null && view.total > view.rows.length ? `${view.rows.length} of ${view.total} deliveries` : plural(view.rows.length, "delivery", "deliveries");
  return [shown, inFlight ? `${inFlight} in flight` : null, failed ? `${failed} failed` : null].filter(Boolean).join(" · ");
}

export function deliveryGetSummary(call: Call): string | null {
  const row = finishedResult(call, parseDeliveryGet);
  if (!row) return null;
  return [row.sender && row.target ? `${row.sender} → ${row.target}` : row.target, humanize(row.status), row.taskId].filter(Boolean).join(" · ");
}

/* ─── Wake-ups ───────────────────────────────────────── */

export interface WakeupRow {
  id: string;
  label: string;
  bot?: string;
  lifecycle?: string;
  /** Next run, or the one-shot time when nothing is scheduled next. */
  at?: string;
  taskId?: string;
  repeat?: string;
  /** The tool's own `for_user`; missing on a result saved before the tool said. */
  forUser?: boolean;
  /** Rings their phone when it fires. */
  ring?: boolean;
}

const flag = (value: unknown) => typeof value === "boolean" ? value : undefined;

function wakeupRow(raw: Json): WakeupRow | null {
  const id = str(raw.id);
  const name = str(raw.name);
  if (!id || !name) return null;
  const timing = asRecord(raw.timing);
  const interval = num(timing?.interval_seconds);
  const cron = str(timing?.cron_expression);
  const label = name.replace(/^wakeup:[^:]+:[0-9a-f]+:/, "");
  return {
    id,
    label,
    bot: str(raw.bot_id),
    lifecycle: str(raw.lifecycle),
    at: str(raw.next_run_at) ?? str(timing?.once_at),
    taskId: str(raw.description)?.match(/task_id=(TASK-\d+)/)?.[1],
    repeat: cron ? cronText(cron) ?? `cron ${cron}` : interval ? `every ${interval}s` : undefined,
    forUser: flag(raw.for_user),
    ring: flag(raw.ring),
  };
}

export interface WakeupView { action: string; rows: WakeupRow[] }

export function parseWakeup(raw: unknown, args?: unknown): WakeupView | null {
  const request = toolArgs(args);
  const action = str(request.action) ?? "create";
  return unwrapToolResult(raw, (value) => {
    const record = asRecord(value);
    if (!record) return null;
    if (Array.isArray(record.wakeups)) {
      const rows = everyRow(record.wakeups, wakeupRow);
      return rows ? { action, rows } : null;
    }
    const row = wakeupRow(record);
    // Older results didn't say who it's for, but the request that made it did.
    return row ? { action, rows: [{ ...row, forUser: row.forUser ?? flag(request.for_user), ring: row.ring ?? flag(request.ring) }] } : null;
  });
}

/** Who a wake-up is for, as marked beside the tool's name: from the request at once, then the result. */
export function wakeupAudience(call: Call): { forUser: boolean; bot?: string; inBody: boolean } | null {
  const request = toolArgs(call.arguments);
  if (request.action === "list") return null;
  const row = finishedResult(call, (raw) => parseWakeup(raw, call.arguments))?.rows[0];
  return { forUser: row?.forUser ?? request.for_user === true, bot: row?.bot ?? str(request.target_bot_id), inBody: !!row };
}

export interface WakeupClock { full: string; compact: string }

/** "7:17pm", or "19:17" where that doesn't fit; the day apart, and none for today. */
const splitClock = (when: string): { clock?: WakeupClock; day?: string } => {
  const [, day, hour, minute, half] = /^(.+) at (\d+):(\d\d)\s(AM|PM)$/.exec(when) ?? [];
  if (!day) return { day: when };
  const hour24 = (Number(hour) % 12) + (half === "PM" ? 12 : 0);
  return {
    clock: { full: `${hour}${minute === "00" ? "" : `:${minute}`}${half.toLowerCase()}`, compact: `${String(hour24).padStart(2, "0")}:${minute}` },
    day: day === "Today" ? undefined : day,
  };
};

/** That it's over, or when it fires; then what it's about. Who it's for is marked before this, where it
 * can't be cut off. */
export function wakeupSummary(call: Call): string | null {
  const summary = wakeupParts(call);
  return summary && joined(summary.when, summary.about);
}

/** A phone card's wording: the clock, or that it's over, first and apart, so only what follows it is cut short. */
export function wakeupNarrowSummary(call: Call): { clock?: WakeupClock; ended?: string; rest: string } | null {
  const summary = wakeupParts(call);
  if (!summary) return null;
  if (summary.ended) return { ended: summary.ended, rest: summary.about };
  const { clock, day } = summary.when ? splitClock(summary.when) : {};
  return { clock, rest: joined(day, summary.about) };
}

const joined = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");

function wakeupParts(call: Call): { when?: string | null; ended?: string | null; about: string } | null {
  const view = finishedResult(call, (raw) => parseWakeup(raw, call.arguments));
  if (!view) return null;
  if (view.action === "list") {
    const mine = view.rows.filter((row) => row.forUser).length;
    if (view.rows.length === 0) return { about: "No wake-ups" };
    return { about: joined(plural(view.rows.length, "wake-up"), mine ? `${mine} for you` : null) };
  }
  const row = view.rows[0];
  if (!row) return null;
  const ended = view.action === "cancel" ? "Cancelled" : /^active$/i.test(row.lifecycle ?? "") ? null : humanize(row.lifecycle ?? view.action);
  const when = ended ?? row.repeat ?? (row.at && dayAndTimeHere(row.at));
  return { when, ended, about: joined(row.ring ? "Phone call" : null, clip(row.label, 50), row.taskId) };
}

/* ─── Ops catalog ────────────────────────────────────── */

export interface OperationRow {
  slug: string;
  title?: string;
  summary?: string;
  risk?: string;
  category?: string;
  enabled?: boolean;
  timeoutSeconds?: number;
  args: { name: string; required: boolean; description?: string }[];
}

function operationRow(raw: Json): OperationRow | null {
  const slug = str(raw.slug);
  if (!slug) return null;
  const schema = asRecord(raw.args_schema);
  const required = new Set(list(schema?.required).filter((v): v is string => typeof v === "string"));
  const args = Object.entries(asRecord(schema?.properties) ?? {}).map(([name, spec]) => ({
    name, required: required.has(name), description: str(asRecord(spec)?.description),
  }));
  return {
    slug,
    title: str(raw.title),
    summary: str(raw.summary) ?? str(raw.description),
    risk: str(raw.risk_level),
    category: str(raw.category),
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : undefined,
    timeoutSeconds: num(raw.timeout_seconds),
    args,
  };
}

export interface OperationsView { rows: OperationRow[]; single: boolean }

export const parseOperations = (raw: unknown) => unwrapToolResult(raw, (value): OperationsView | null => {
  const record = asRecord(value);
  if (!record) return null;
  if (Array.isArray(record.operations)) {
    const rows = everyRow(record.operations, operationRow);
    return rows ? { rows, single: false } : null;
  }
  const one = asRecord(record.operation);
  const row = one ? operationRow(one) : null;
  return row ? { rows: [row], single: true } : null;
});

export function operationsSummary(call: Call): string | null {
  const view = finishedResult(call, parseOperations);
  if (!view) return null;
  if (view.single && view.rows[0]) return [view.rows[0].slug, view.rows[0].risk ? `${view.rows[0].risk} risk` : null].filter(Boolean).join(" · ");
  return view.rows.length ? plural(view.rows.length, "operation") : "No operations";
}

/* ─── Ops approvals ──────────────────────────────────── */

export interface ApprovalRow {
  id: string;
  operation?: string;
  title?: string;
  requestedBy?: string;
  at?: string;
  risk?: string;
  status?: string;
  resolvedBy?: string;
  reason?: string;
  args: [string, string][];
  /** Decided, but the run has not been admitted yet. */
  awaitingAdmission?: boolean;
  /** The run's own state, separate from the approval decision. */
  executionState?: string;
  /** The tool's message when it refused with the current record (already_resolved). */
  notice?: string;
}

function approvalRow(raw: Json): ApprovalRow | null {
  const id = str(raw.request_id);
  if (!id) return null;
  const args = Object.entries(asRecord(raw.args) ?? {})
    .filter(([, v]) => ["string", "number", "boolean"].includes(typeof v))
    .map(([k, v]): [string, string] => [k, String(v)]);
  return {
    id,
    operation: str(raw.operation),
    title: str(raw.title),
    requestedBy: str(raw.requested_by),
    at: str(raw.resolved_at) ?? str(raw.created_at),
    risk: str(raw.risk_level) ?? str(raw.severity),
    status: str(raw.status),
    resolvedBy: str(raw.resolved_by_bot) ?? str(raw.resolved_by),
    reason: str(raw.reason),
    args,
    awaitingAdmission: typeof raw.awaiting_admission === "boolean" ? raw.awaiting_admission : undefined,
    executionState: str(raw.execution_state),
    notice: str(raw.error) ? str(raw.message) ?? humanize(str(raw.error)!) : undefined,
  };
}

/** `refusal`: an `{error, message}` the tool returned as data, shown as text. */
export interface ApprovalsView { rows: ApprovalRow[]; single: boolean; refusal?: string }

export const parseApprovals = (raw: unknown) => unwrapToolResult(raw, (value): ApprovalsView | null => {
  const record = asRecord(value);
  if (!record) return null;
  if (str(record.error) && !record.request_id) return { rows: [], single: false, refusal: str(record.message) ?? humanize(str(record.error)!) };
  if (Array.isArray(record.data)) {
    const rows = everyRow(record.data, approvalRow);
    return rows ? { rows, single: false } : null;
  }
  const row = approvalRow(record);
  return row ? { rows: [row], single: true } : null;
});

/** "run pending" etc.; nothing when the approval has no run. */
export function runLabel(state?: string): string | null {
  return state && state !== "not_applicable" ? `run ${humanize(state).toLowerCase()}` : null;
}

export function approvalsSummary(call: Call): string | null {
  const view = finishedResult(call, parseApprovals);
  if (!view) return null;
  if (view.refusal) return clip(view.refusal, 60);
  if (view.single && view.rows[0]) {
    const row = view.rows[0];
    return [row.notice ? "Already resolved" : null, row.operation, row.status ? humanize(row.status) : null,
      row.awaitingAdmission ? "awaiting admission" : null, runLabel(row.executionState),
      row.requestedBy ? `by ${row.requestedBy}` : null].filter(Boolean).join(" · ");
  }
  return view.rows.length ? `${plural(view.rows.length, "approval")} pending` : "No pending approvals";
}

/* ─── self_house ─────────────────────────────────────── */

export interface HouseMove { bot?: string; house?: string; changed?: boolean; pinned?: boolean; pinChanged?: boolean; effective?: string; previewHost?: string; vacated?: string }

export interface HousePreview { up?: boolean; branch?: string; commit?: string; task?: string }

export interface HouseRow {
  house: string;
  status: string;
  configured?: boolean;
  harness?: string;
  tenants: { bot: string; pinned: boolean }[];
  previewHost?: string;
  /** `unknown` when the preview lookup could not tell. */
  preview?: HousePreview | "unknown";
}

export interface HouseList {
  you: { bot?: string; house?: string; pinned: boolean; eligible?: boolean; reason?: string };
  poolConfigured?: boolean;
  houses: HouseRow[];
}

export type HouseView =
  | ({ kind: "move" } & HouseMove)
  | ({ kind: "list" } & HouseList)
  | { kind: "refused"; code: string; message?: string; house?: string };

function housePreview(raw: unknown): HouseRow["preview"] {
  if (raw === "unknown") return "unknown";
  const record = asRecord(raw);
  if (!record) return undefined;
  return { up: typeof record.up === "boolean" ? record.up : undefined, branch: str(record.branch), commit: str(record.commit), task: str(record.task) };
}

function houseRow(raw: Json): HouseRow | null {
  const house = str(raw.house);
  const status = str(raw.status);
  const tenants = everyRow(raw.tenants ?? [], (tenant) => (str(tenant.bot) ? { bot: str(tenant.bot)!, pinned: tenant.pinned === true } : null));
  if (!house || !status || !tenants) return null;
  return {
    house, status, tenants,
    configured: typeof raw.configured === "boolean" ? raw.configured : undefined,
    harness: str(raw.harness),
    previewHost: str(raw.preview_host),
    preview: housePreview(raw.preview),
  };
}

export const parseHouse = (raw: unknown) => unwrapToolResult(raw, (value): HouseView | null => {
  const record = asRecord(value);
  if (!record) return null;
  const you = asRecord(record.you);
  if (you && Array.isArray(record.houses)) {
    const houses = everyRow(record.houses, houseRow);
    if (!houses) return null;
    return {
      kind: "list", houses,
      you: { bot: str(you.bot), house: str(you.house), pinned: you.pinned === true, eligible: typeof you.eligible === "boolean" ? you.eligible : undefined, reason: str(you.reason) },
      poolConfigured: typeof record.pool_configured === "boolean" ? record.pool_configured : undefined,
    };
  }
  const code = str(record.error);
  if (code) return { kind: "refused", code, message: str(record.message), house: str(record.house) };
  if (!("house" in record) || !str(record.bot)) return null;
  return {
    kind: "move",
    bot: str(record.bot),
    house: str(record.house),
    changed: typeof record.changed === "boolean" ? record.changed : undefined,
    pinned: typeof record.pinned === "boolean" ? record.pinned : undefined,
    pinChanged: record.pin_changed === true,
    effective: str(record.effective),
    previewHost: str(record.preview_host),
    vacated: str(record.vacated),
  };
});

export function houseTone(status: string): "good" | "bad" | "wait" {
  return status === "free" ? "good" : /down|incompatible|unconfigured/.test(status) ? "bad" : "wait";
}

/* ─── ops_quiesce_ack ────────────────────────────────── */

/** The result is only `{recorded, gate_id}`; what the bot said comes from its request. */
export interface QuiesceAckView { recorded: boolean; gateId?: string; status?: string; note?: string }

export function parseQuiesceAck(raw: unknown, args?: unknown): QuiesceAckView | null {
  const request = toolArgs(args);
  return unwrapToolResult(raw, (value) => {
    const record = asRecord(value);
    if (!record || typeof record.recorded !== "boolean") return null;
    const gate = num(record.gate_id) ?? str(record.gate_id);
    return { recorded: record.recorded, gateId: gate == null ? undefined : String(gate), status: str(request.status), note: str(request.note) };
  });
}

export function quiesceTone(status?: string): "good" | "bad" | "wait" {
  return status === "finished" ? "good" : status === "cannot_stop" ? "bad" : "wait";
}

export function quiesceAckSummary(call: Call): string | null {
  const view = finishedResult(call, (raw) => parseQuiesceAck(raw, call.arguments));
  if (!view) return null;
  if (!view.recorded) return "Not recorded";
  return [view.status ? humanize(view.status) : "Recorded", view.gateId ? `gate ${view.gateId}` : null].filter(Boolean).join(" · ");
}

/** What the call did: a move, a pin or unpin in place, or nothing. */
export function houseOutcome(view: HouseMove): string | null {
  if (view.changed === true) return view.pinned ? "moved and pinned" : "moved";
  if (view.pinChanged) return view.pinned ? "pinned" : "unpinned";
  return view.changed === false ? "unchanged" : null;
}

export function houseSummary(call: Call): string | null {
  const view = finishedResult(call, parseHouse);
  if (!view) return null;
  if (view.kind === "refused") return `Refused: ${view.message ? clip(view.message, 60) : humanize(view.code)}`;
  if (view.kind === "list") {
    const free = view.houses.filter((row) => row.status === "free").length;
    return [view.you.house ? `In house ${view.you.house}` : "On shared dev", plural(view.houses.length, "house"),
      view.houses.length ? `${free} free` : null].filter(Boolean).join(" · ");
  }
  const where = view.house ? `House ${view.house}` : "Shared dev";
  return [where, houseOutcome(view)].filter(Boolean).join(" · ");
}
