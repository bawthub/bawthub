/**
 * Agent context health/reset, sessions and the self_* readers (TASK-2620),
 * parsed into view models plus a header summary each. React-free.
 */

import { asRecord, everyRow, clip, finishedResult, humanize, list, num, plural, records, str, toolArgs, unwrapToolResult, type Json } from "./parse";

type Call = { name?: string; status?: string; error?: boolean; result?: unknown; arguments?: unknown };

/** 272000 → "272k", 1000000 → "1M". */
export function tokenCount(value: number): string {
  if (value >= 1_000_000) return `${+(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(value);
}

export function groupedNumber(value: number): string {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

const bool = (value: unknown) => (typeof value === "boolean" ? value : undefined);

/* ─── agent_context_health ───────────────────────────── */

export interface ContextHealthView {
  bot?: string;
  state: string;
  backend?: string;
  used?: number;
  ceiling?: number;
  remaining?: number;
  ratio?: number;
  warning?: number;
  critical?: number;
  ceilingSource?: string;
  /** Configured and provider ceilings, when the two disagree. */
  disagreement?: { configured?: number; provider?: number };
  observedAt?: string;
  estimated: boolean;
  promptStale?: boolean;
  lastAction?: { action: string; reason?: string };
}

export const parseContextHealth = (raw: unknown) => unwrapToolResult(raw, (value): ContextHealthView | null => {
  const record = asRecord(value);
  const state = str(record?.state);
  if (!record || !state || !("effective_ceiling_tokens" in record || "usage_ratio" in record)) return null;
  const last = asRecord(record.last_lifecycle_action);
  const lastAction = str(last?.action);
  return {
    bot: str(record.bot_id),
    state,
    backend: str(record.backend),
    used: num(record.resident_prompt_tokens),
    ceiling: num(record.effective_ceiling_tokens),
    remaining: num(record.remaining_tokens),
    ratio: num(record.usage_ratio),
    warning: num(record.warning_ratio),
    critical: num(record.critical_ratio),
    ceilingSource: str(record.ceiling_source),
    disagreement: record.ceiling_disagreement === true
      ? { configured: num(record.configured_ceiling_tokens), provider: num(record.provider_ceiling_tokens) } : undefined,
    observedAt: str(record.usage_observed_at),
    estimated: str(record.usage_status) === "estimated" || /estimate/i.test(str(record.resident_source) ?? ""),
    promptStale: bool(record.prompt_stale),
    lastAction: lastAction ? { action: lastAction, reason: str(last?.reason) } : undefined,
  };
});

export function contextTone(view: Pick<ContextHealthView, "ratio" | "warning" | "critical">): "good" | "bad" | "wait" {
  if (view.ratio == null) return "wait";
  if (view.ratio >= (view.critical ?? 0.9)) return "bad";
  return view.ratio >= (view.warning ?? 0.75) ? "wait" : "good";
}

export function contextHealthSummary(call: Call): string | null {
  const view = finishedResult(call, parseContextHealth);
  if (!view) return null;
  const usage = view.ratio != null && view.ceiling != null ? `${Math.round(view.ratio * 100)}% of ${tokenCount(view.ceiling)}` : null;
  return [view.bot, humanize(view.state), usage].filter(Boolean).join(" · ");
}

/* ─── agent_context_reset ────────────────────────────── */

export interface ContextResetView {
  ok: boolean;
  bot?: string;
  outcome?: string;
  oldSession?: string;
  newSession?: string;
  reason?: string;
  stage?: string;
  policy?: string;
  why?: string;
}

export function policyLabel(policy?: string): string | undefined {
  return policy === "reset_retain_history" ? "history kept" : policy === "reset_without_history" ? "history cleared" : policy ? humanize(policy) : undefined;
}

export function parseContextReset(raw: unknown, args?: unknown): ContextResetView | null {
  const request = toolArgs(args);
  const base = { policy: str(request.session_policy), why: str(request.reason) };
  return unwrapToolResult(raw, (value) => {
    const record = asRecord(value);
    if (!record) return null;
    const error = asRecord(record.error);
    if (record.success === false && error) {
      return { ...base, ok: false, bot: str(request.bot_id), outcome: str(error.outcome) ?? "failed", stage: str(error.stage), reason: str(error.reason) ?? str(error.message) };
    }
    if (typeof record.reset !== "boolean" || !("new_session_id" in record || "old_session_id" in record)) return null;
    return {
      ...base, ok: record.reset && record.ok !== false, bot: str(record.bot_id) ?? str(request.bot_id), outcome: str(record.outcome),
      oldSession: str(record.old_session_id), newSession: str(record.new_session_id), reason: str(record.reason),
    };
  });
}

export function contextResetSummary(call: Call): string | null {
  const view = finishedResult(call, (raw) => parseContextReset(raw, call.arguments));
  if (!view) return null;
  if (!view.ok) return [view.bot, `${humanize(view.outcome ?? "failed")}${view.reason ? `: ${clip(view.reason, 60)}` : ""}`].filter(Boolean).join(" · ");
  return [view.bot, "Reset", policyLabel(view.policy)].filter(Boolean).join(" · ");
}

/* ─── sessions_* ─────────────────────────────────────── */

export interface SessionRow {
  id: string;
  bot?: string;
  status?: string;
  startedAt?: string;
  endedAt?: string;
  title?: string;
  model?: string;
  messages?: number;
  tokens?: number;
}

function sessionRow(raw: Json): SessionRow | null {
  const id = str(raw.id);
  if (!id || !str(raw.bot_id) || !("started_at" in raw)) return null;
  const meta = asRecord(raw.session_metadata);
  const continuity = asRecord(meta?.continuity);
  return {
    id,
    bot: str(raw.bot_id),
    status: str(raw.status),
    startedAt: str(raw.started_at),
    endedAt: str(raw.ended_at),
    title: str(meta?.title),
    model: str(continuity?.model),
    messages: num(continuity?.message_count),
    tokens: num(continuity?.approx_tokens),
  };
}

export type SessionsView =
  | { kind: "one"; row: SessionRow }
  | { kind: "list"; rows: SessionRow[] }
  | { kind: "rotated"; id: string }
  | { kind: "closed"; closed: boolean };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const parseSessions = (raw: unknown) => unwrapToolResult(raw, (value): SessionsView | null => {
  // sessions_close returns a bare bool: archived now, or no row changed (already closed, missing or not yours).
  if (typeof value === "boolean") return { kind: "closed", closed: value };
  if (value === "true" || value === "false") return { kind: "closed", closed: value === "true" };
  // sessions_rotate and sessions_get_or_create_active return a bare session id.
  if (typeof value === "string") return UUID.test(value.trim()) ? { kind: "rotated", id: value.trim() } : null;
  if (Array.isArray(value)) {
    const rows = value.map((item) => { const record = asRecord(item); return record ? sessionRow(record) : null; });
    return rows.every((row): row is SessionRow => row !== null) ? { kind: "list", rows } : null;
  }
  const record = asRecord(value);
  const row = record ? sessionRow(record) : null;
  return row ? { kind: "one", row } : null;
});

export function sessionsSummary(call: Call): string | null {
  const view = finishedResult(call, parseSessions);
  if (!view) return null;
  if (view.kind === "closed") return view.closed ? "Session closed" : "No session changed";
  if (view.kind === "rotated") return `${/get_or_create/.test(call.name ?? "") ? "Active session" : "New session"} ${view.id.slice(0, 8)}`;
  if (view.kind === "list") return view.rows.length ? plural(view.rows.length, "session") : "No sessions";
  const { row } = view;
  return [row.bot, row.status ? humanize(row.status) : null, row.title ? clip(row.title, 50) : null].filter(Boolean).join(" · ");
}

/* ─── self_model ─────────────────────────────────────── */

export interface ModelRef { endpointId?: string; model: string; harness?: string; accessPath?: string; contextWindow?: number }

function modelRef(raw: unknown): ModelRef | undefined {
  const record = asRecord(raw);
  const model = str(record?.model);
  if (!record || !model) return undefined;
  const endpoint = num(record.endpoint_id) ?? str(record.endpoint_id);
  return {
    endpointId: endpoint == null ? undefined : String(endpoint),
    model,
    harness: str(record.harness),
    accessPath: str(record.access_path),
    contextWindow: num(record.context_window),
  };
}

/** The follow-up turn a switch may queue with `continue_prompt`. */
export interface ContinueReceipt { state: "queued" | "uncertain" | "refused"; deliveryId?: string; error?: string }

export interface SelfModelView {
  bot?: string;
  action: string;
  /** Absent when the call failed before the current model was read. */
  current?: ModelRef;
  previous?: ModelRef;
  options: ModelRef[];
  /** Only an explicit `switched: true` counts as a switch. */
  switched?: boolean;
  changed?: boolean;
  error?: string;
  note?: string;
  continued?: ContinueReceipt;
}

function continueReceipt(raw: unknown): ContinueReceipt | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  if (record.queued === true) return { state: "queued", deliveryId: str(record.delivery_id) };
  if (record.queued === null || record.outcome === "uncertain") return { state: "uncertain", error: str(record.error) };
  return { state: "refused", error: str(record.error) };
}

export const parseSelfModel = (raw: unknown) => unwrapToolResult(raw, (value): SelfModelView | null => {
  const record = asRecord(value);
  if (!record || !str(record.action)) return null;
  const current = modelRef(record.current);
  const error = str(record.error);
  if (!current && !error) return null;
  const options = everyRow(record.options ?? [], (item) => modelRef(item) ?? null);
  if (!options) return null;
  return {
    bot: str(record.bot_id),
    action: str(record.action)!,
    current,
    previous: modelRef(record.previous),
    options,
    switched: bool(record.switched),
    changed: bool(record.changed),
    error,
    note: str(record.note),
    continued: continueReceipt(record.continue),
  };
});

export function selfModelSummary(call: Call): string | null {
  const view = finishedResult(call, parseSelfModel);
  if (!view) return null;
  if (view.action === "switch") {
    if (view.switched !== true) return [view.bot, `Switch refused${view.error ? `: ${clip(view.error, 60)}` : ""}`].filter(Boolean).join(" · ");
    const move = view.changed && view.previous && view.current ? `${view.previous.model} → ${view.current.model}` : view.current?.model;
    return [view.bot, move, view.changed === false ? "unchanged" : null,
      view.continued && view.continued.state !== "queued" ? `continue ${view.continued.state}` : null].filter(Boolean).join(" · ");
  }
  if (view.error) return [view.bot, clip(view.error, 60)].filter(Boolean).join(" · ");
  return [view.bot, view.current?.model, view.options.length ? plural(view.options.length, "option") : null].filter(Boolean).join(" · ");
}

/* ─── self_system_prompt ─────────────────────────────── */

export interface PromptEdit {
  updated: boolean;
  added?: number;
  removed?: number;
  addedSample: string[];
  removedSample: string[];
  oldLength?: number;
  newLength?: number;
}

export interface SystemPromptView {
  bot?: string;
  name?: string;
  action: string;
  prompt?: string;
  length?: number;
  updatedAt?: string;
  note?: string;
  edit?: PromptEdit;
}

const strings = (value: unknown) => list(value).filter((item): item is string => typeof item === "string");

export const parseSystemPrompt = (raw: unknown) => unwrapToolResult(raw, (value): SystemPromptView | null => {
  const record = asRecord(value);
  if (!record || !str(record.action) || !str(record.bot_id)) return null;
  const prompt = typeof record.system_prompt === "string" ? record.system_prompt : undefined;
  const isEdit = typeof record.updated === "boolean";
  if (prompt === undefined && !isEdit) return null;
  const changes = asRecord(record.changes);
  const oldPrompt = typeof record.old_prompt === "string" ? record.old_prompt : undefined;
  const newPrompt = typeof record.new_prompt === "string" ? record.new_prompt : undefined;
  return {
    bot: str(record.bot_id),
    name: str(record.name),
    action: str(record.action)!,
    prompt: prompt ?? newPrompt,
    length: num(record.length) ?? prompt?.length,
    updatedAt: str(record.updated_at),
    note: str(record.note),
    edit: isEdit ? {
      updated: record.updated === true,
      added: num(changes?.lines_added),
      removed: num(changes?.lines_removed),
      addedSample: strings(changes?.added_sample),
      removedSample: strings(changes?.removed_sample),
      oldLength: num(record.old_length) ?? oldPrompt?.length,
      newLength: num(record.new_length) ?? newPrompt?.length,
    } : undefined,
  };
});

export function systemPromptSummary(call: Call): string | null {
  const view = finishedResult(call, parseSystemPrompt);
  if (!view) return null;
  if (view.edit) {
    const lines = view.edit.added != null || view.edit.removed != null ? `+${view.edit.added ?? 0} −${view.edit.removed ?? 0} lines` : null;
    return [view.bot, view.edit.updated ? "Updated" : "Unchanged", lines].filter(Boolean).join(" · ");
  }
  return [view.bot, view.length != null ? `${groupedNumber(view.length)} characters` : null].filter(Boolean).join(" · ");
}

/* ─── self_tail / self_recap ─────────────────────────── */

export interface TailMessage { role: string; content: string; at?: string }
export interface TailView { bot?: string; messages: TailMessage[]; total?: number; truncated?: boolean }

export function parseSelfTail(raw: unknown, args?: unknown): TailView | null {
  const bot = str(toolArgs(args).bot_id);
  return unwrapToolResult(raw, (value) => {
    const record = asRecord(value);
    if (!record || !Array.isArray(record.messages) || !("count_returned" in record || "total_available" in record)) return null;
    const messages = records(record.messages).flatMap((message): TailMessage[] => {
      const role = str(message.role);
      return role && typeof message.content === "string" ? [{ role, content: message.content, at: str(message.timestamp) }] : [];
    });
    return { bot, messages, total: num(record.total_available), truncated: bool(record.truncated) };
  });
}

export function selfTailSummary(call: Call): string | null {
  const view = finishedResult(call, (raw) => parseSelfTail(raw, call.arguments));
  if (!view) return null;
  if (!view.messages.length) return [view.bot, "No messages"].filter(Boolean).join(" · ");
  return [view.bot, `last ${plural(view.messages.length, "message")}`].filter(Boolean).join(" · ");
}

export interface RecapView { bot?: string; hours?: number; recap: string }

export function parseSelfRecap(raw: unknown, args?: unknown): RecapView | null {
  const request = toolArgs(args);
  return unwrapToolResult(raw, (value) => {
    const recap = str(asRecord(value)?.recap);
    return recap ? { bot: str(request.bot_id), hours: num(request.hours), recap } : null;
  });
}

export function selfRecapSummary(call: Call): string | null {
  const view = finishedResult(call, (raw) => parseSelfRecap(raw, call.arguments));
  if (!view) return null;
  return [view.bot, "Recap", view.hours != null ? `last ${view.hours} h` : null].filter(Boolean).join(" · ");
}
