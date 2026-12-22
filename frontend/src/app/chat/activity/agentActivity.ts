import type { MessageAttachment } from "../useChatStore";
import { normalizeHistoryAttachments } from "../history/normalize";
import { coalesceSdkToolCalls } from "./coalesceSdkToolCalls";
import { sourceTimestampToIso } from "./toolTiming";
import { workingMemoryWriteRefused } from "../toolResults/workingMemoryResults";
import { errorEnvelope } from "../toolResults/parse";
import { isMcpStyleToolName } from "../toolPresentation";
import {
  mergeToolResultMeta,
  normalizeToolResultMeta,
  type ToolResultMeta,
} from "./toolResultApi";

export interface ToolCallItem {
  index?: number;
  iteration?: number;
  name?: string;
  arguments?: unknown;
  result?: unknown;
  status?: "pending" | "completed" | "interrupted";
  /** Tool failed — the SDK's ToolResultBlock.is_error, threaded from the
   *  bridge through tool_calls_json / the tool_end SSE event. Authoritative
   *  failure signal; absent on legacy rows. */
  is_error?: boolean;
  call_id?: string;
  /** SDK tool_use id + parent id, persisted in tool_call_records /
   *  tool_calls_json (TASK-344). Carried through history recall so sub-agent
   *  nesting survives reload — without them the catch-up hydration strips the
   *  live ids and every child card un-nests. Absent on legacy rows. */
  tool_use_id?: string | null;
  parent_tool_use_id?: string | null;
  /** TASK-2110: provider id of the LLM response that requested this call.
   *  Null on legacy/unsupported rows (no response divider). */
  response_id?: string | null;
  /** Backend that produced this tool call ("claude-code", "codex", ...).
   *  Persisted in turn_logs.tool_calls_json so history recall can route
   *  to the provider-aware renderer registry (FileChangeBody, BashBody,
   *  …). Older rows that pre-date persistence won't carry it and will
   *  fall back to the generic body. */
  provider?: string;
  /** Alias emitted by the canonical turn-detail payload. */
  tool?: string;
  /** Chars of assistant text emitted before this tool fired. Drives the
   *  interleaved transcript (text → tool → text). Null on legacy rows. */
  text_offset?: number | null;
  /** TASK-3118: reasoning units written before this tool fired. Null on legacy rows. */
  reasoning_offset?: number | null;
  /** Real per-call source timestamp (epoch seconds, from tool_call_records
   *  written incrementally per tool_start event). Absent on legacy rows /
   *  non-agent turns → createdAt falls back to the event-level value. */
  started_at?: number | string;
  ended_at?: number | string;
  /** TASK-1095: when the tool actually began executing (epoch seconds). */
  exec_started_at?: number | string | null;
  /** Explicit producer support; absence must retain legacy running behavior. */
  exec_tracked?: boolean;
  duration_ms?: number;
  /** TASK-305 (persistence): when this tool call was gated by an approval
   *  policy, the approval request id. Persisted in tool_call_records so
   *  the approval card reconstructs on history load. Null on non-gated /
   *  legacy rows. */
  approval_request_id?: string | null;
  /** Terminal approval status: "approved" | "denied" | "cancelled" |
   *  "responded". Null until resolved / on non-gated calls. */
  approval_status?: string | null;
  /** TASK-1609: the approve_ops holder that decided this call's approval, and
   *  its reason. Present only when a grant holder (not a person) decided. */
  approval_resolved_by_bot?: string | null;
  approval_resolution_message?: string | null;
  /** True when this tool ran on a continuation turn and consumed a live
   *  approval grant. Persisted in tool_call_records so the gold badge
   *  survives reload. */
  preapproved?: boolean | null;
  result_meta?: unknown;
  /** TASK-977: media this call produced, as enriched envelopes (same shape as
   *  /v1/history attachments). Absent on legacy / media-less rows. */
  attachments?: unknown;
}

export interface ToolCallEvent {
  turn_id?: string;
  /** Durable terminal signal; persisted tool rows also exist during live turns. */
  turn_ended_at?: string | null;
  created_at?: string;
  request_id?: string;
  model?: string;
  bot_id?: string;
  user_id?: string;
  message_id?: string;
  message_role?: string;
  message_timestamp?: number;
  tool_call_count?: number;
  tool_calls?: ToolCallItem[];
  /** TASK-2110: every observed LLM response of this turn (see llmResponses). */
  responses?: unknown[];
  /** TASK-2169: persisted sub-agent workers (see workerHistory). */
  workers?: unknown[];
}

export interface ToolActivityCall {
  key: string;
  turnId: string;
  messageId: string;
  createdAt: string;
  model?: string;
  index: number;
  iteration: number;
  name: string;
  arguments: unknown;
  result: unknown;
  status: "pending" | "completed" | "interrupted";
  /** Tool failed (SDK ToolResultBlock.is_error). The single authoritative
   *  failure signal — consumers must use `toolCallFailed()` rather than
   *  re-deriving failure from result text. Undefined = unknown/not reported. */
  error?: boolean;
  fingerprint?: string;
  /** OpenAI-compatible call ID for matching chat completion ↔ unified stream events */
  callId?: string;
  /** Run duration in ms, measured from execution start (see toolTiming.ts). */
  durationMs?: number;
  /** TASK-1095: backend-reported execution start (ISO). Absent = not reported. */
  executingAt?: string;
  /** TASK-1095: this call's backend reports execution start, so a pending call
   *  without `executingAt` is queued, not running. */
  execTracked?: boolean;
  /** When this call's turn ended (ISO), from history; absent while it runs. */
  turnEndedAt?: string;
  /** TASK-3760: a background command that was stopped, so its end is known. */
  stopped?: boolean;
  /** An ended background command's stored launch notice, for Raw; `result` then says how it ended. */
  launchResult?: unknown;
  /** TASK-3670: set while the args are the model's partial draft (newest
   *  draft number); absent once the real tool_start has the full args. */
  argsSeq?: number;
  /** Backend that produced this tool call ("claude-code", "codex").
   *  The tool render registry dispatches on
   *  (provider, name) so each harness can show its native tool shape. */
  provider?: string;
  /** SDK-supplied tool_use id (e.g. ``toolu_*`` from the Claude Agent SDK).
   *  Distinct from ``callId`` which is the OpenAI-shape id chat_streaming
   *  assigns for the streaming chunk protocol.  Used by the inline
   *  AskUserQuestion picker to pair an activity card to its pending-question
   *  row from /v1/chat/pending-questions or the tool.await_result SSE chunk. */
  toolUseId?: string;
  /** TASK-344: when this tool ran inside a sub-agent, the `toolUseId` of the
   *  spawning Agent/Workflow card. Undefined for top-level calls. Lets the
   *  turn renderer nest this card under its parent Agent card (and drop it
   *  from the flat list). */
  parentToolUseId?: string;
  /** TASK-2110: provider id of the LLM response that requested this call.
   *  Identity, not display state: the first known value is kept. */
  responseId?: string;
  /** Chars of assistant text emitted before this tool fired. When present,
   *  buildParts() splits the assistant message at these offsets to render a
   *  fully interleaved transcript. Undefined → legacy single-bubble layout. */
  textOffset?: number;
  /** TASK-3118: reasoning units written before this tool fired; lets a
   *  reloaded reply split its reasoning between the calls. */
  reasoningOffset?: number;
  /** TASK-305: this tool ran on a continuation turn because it consumed a live
   *  approval grant — i.e. it was pre-approved. Set ONLY from the bridge's
   *  `tool_preapproved` unified event (the single source of truth); never
   *  re-derived on the client. Drives the gold/lock affordance on the card. */
  preapproved?: boolean;
  /** TASK-305 (persistence): approval request id linking this tool call to
   *  its approval gate. Populated from tool_call_records on history load;
   *  on the live path, toolUseId == requestId for gated calls already. */
  approvalRequestId?: string;
  /** Terminal approval status: "approved" | "denied" | "cancelled" |
   *  "responded". Populated from tool_call_records on history load. */
  approvalStatus?: string;
  /** TASK-1609: the grant-holding bot that decided the approval, and its
   *  reason. From history (`approval_resolved_by_bot`) or the live
   *  `approval_resolved` event; absent when a person decided. */
  approvalResolvedByBot?: string;
  approvalResolutionMessage?: string;
  /** TASK-483/977: media this tool call produced (generate_image, Playwright
   *  screenshots). Stamped live from the tool_end event and rehydrated from
   *  `/v1/tool-calls` on refresh/reload, so the inline preview persists; the
   *  end-of-turn attachment grid remains the turn-level fallback. */
  attachments?: MessageAttachment[];
  /** Durable full-result locator and fidelity metadata. */
  resultMeta?: ToolResultMeta;
}

/** The model is still writing this call's arguments (TASK-3670 drafts). A turn
 *  stopped mid-draft leaves the partial args but nothing is being written. */
export const isWritingArgs = (call: ToolActivityCall): boolean => call.status === "pending" && call.argsSeq != null;

/** A call's description once it is whole, never the part written so far: while
 *  the arguments are being written, only the last one can still be growing. */
export function wholeDescription(call: ToolActivityCall): string {
  const args = call.arguments;
  if (!args || typeof args !== "object") return "";
  if (isWritingArgs(call) && Object.keys(args).at(-1) === "description") return "";
  const { description } = args as { description?: unknown };
  return typeof description === "string" ? description.trim() : "";
}

/** TASK-1148: why the bridge ended a worker (ids, durations, limits only). */
export interface SubagentFailure {
  status: "timed_out";
  stopped_by: "bridge_liveness";
  reason: string;
  tool_use_id: string;
  task_id: string;
  idle_seconds: number;
  limit_seconds: number;
}

/** TASK-344: state of a sub-agent spawned by the Agent or Workflow tool.
 *  Keyed by `taskId` within a parent tool_use_id bucket. */
export interface SubagentInfo {
  taskId: string;
  description: string;
  status: "started" | "running" | "completed" | "failed" | "stopped" | "timed_out";
  /** TASK-1148: diagnostic when the bridge timed the worker out. */
  failure?: SubagentFailure | null;
  lastToolName?: string | null;
  summary?: string | null;
  usage?: import("./subagentUsage").SubagentUsage | null;
  updatedAt: number;
}

export interface HistoryMessageRef {
  id?: string;
  role?: string;
  timestamp?: string | number;
}

function stableSerialize(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(String(value));
}

export function hasCompletionResult(result: unknown): boolean {
  return result !== undefined && result !== null;
}

export function resolveToolStatus(status: unknown, result: unknown, turnEndedAt?: string | null): ToolActivityCall["status"] {
  if (status === "interrupted") return "interrupted";
  if (status === "completed" || hasCompletionResult(result)) return "completed";
  return turnEndedAt ? "interrupted" : "pending";
}

/** A real result supersedes interruption; stale starts never reopen either. */
export function mergeToolStatus(base: ToolActivityCall["status"], update: ToolActivityCall["status"]): ToolActivityCall["status"] {
  if (base === "completed" || update === "completed") return "completed";
  return base === "interrupted" || update === "interrupted" ? "interrupted" : "pending";
}

/** Settle a stale snapshot against known terminal parents, preserving identity. */
export function interruptTerminalToolCalls(calls: ToolActivityCall[], isTerminal: (turnId: string) => boolean): ToolActivityCall[] {
  if (!calls.some((call) => call.status === "pending" && isTerminal(call.turnId))) return calls;
  return calls.map((call) => call.status === "pending" && isTerminal(call.turnId)
    ? { ...call, status: "interrupted" as const } : call);
}

/**
 * Single source of truth for "did this tool call fail?".
 *
 * Every consumer (card outline, FileChangeBody badge, …) must call this rather
 * than re-deriving failure from result text — that logic lived in two places
 * and drifted. Failure is reported authoritatively by the backend:
 *   1. `error` — the SDK's ToolResultBlock.is_error, threaded end-to-end from
 *      the claude-code bridge. Definitive when present.
 *   2. Codex `file_change` (apply_patch) carries no is_error; its result string
 *      IS the change status ("completed"/"ok" = success, anything else = the
 *      failure reason). The only place we still infer from result text.
 *
 * Pending calls never count as failed — there's no outcome yet.
 */
export function toolCallFailed(call: { status: string; error?: boolean; name?: string; result?: unknown }): boolean {
  if (call.status !== "completed") return false;
  if (call.error === true) return true;
  // Working-memory writes return refusals as plain JSON with an `error` code.
  if (workingMemoryWriteRefused(call)) return true;
  // MCP tools that report a refusal as plain `{"error": …}` JSON.
  if (isMcpStyleToolName(call.name ?? "") && errorEnvelope(call.result)) return true;
  if (call.name === "file_change") {
    // TASK-3605: a command run reported as a file change returns its exit code.
    const record = call.result && typeof call.result === "object" ? call.result as Record<string, unknown> : null;
    if (record && typeof record.exitCode === "number") return record.exitCode !== 0;
    const r = typeof call.result === "string" ? call.result : "";
    return Boolean(r) && r !== "completed" && r !== "ok";
  }
  return false;
}

export function makeToolFingerprint(name: string, args: unknown): string {
  return `${name}::${stableSerialize(args ?? null)}`;
}

function asTimestamp(value?: string): number {
  if (!value) return 0;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : 0;
}

/**
 * Per-call createdAt: prefer the call's own `started_at` (the real source
 * event timestamp surfaced from tool_call_records) over the event-level
 * `created_at` (which is the turn start, identical for every call in the
 * turn). Returns an ISO string so both formatMessageTimestamp and the
 * asTimestamp sort comparator handle it consistently. Falls back to the
 * event timestamp when the call has no per-call timing (legacy rows).
 */
function callCreatedAt(call: ToolCallItem, event: ToolCallEvent): string {
  return sourceTimestampToIso(call.started_at) ?? (event.created_at || "");
}

function callDurationMs(call: ToolCallItem): number | undefined {
  return typeof call.duration_ms === "number" ? call.duration_ms : undefined;
}

function asEpochSeconds(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 10_000_000_000 ? value / 1000 : value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    const normalized =
      /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?$/.test(trimmed)
        ? `${trimmed.replace(" ", "T")}Z`
        : trimmed;
    const numeric = Number(normalized);
    if (Number.isFinite(numeric)) {
      return numeric > 10_000_000_000 ? numeric / 1000 : numeric;
    }
    const parsed = Date.parse(normalized);
    if (!Number.isNaN(parsed)) return parsed / 1000;
  }
  return null;
}

function makeCallKey(input: {
  turnId: string;
  messageId: string;
  iteration: number;
  index: number;
  name: string;
  callId?: string;
}): string {
  const suffix = input.callId ? `:${input.callId}` : "";
  return `${input.turnId}:${input.messageId}:${input.iteration}:${input.index}:${input.name}${suffix}`;
}

function normalizeCall(event: ToolCallEvent, call: ToolCallItem): ToolActivityCall | null {
  const messageId = event.message_id || "";
  return messageId ? normalizeCallForMessageId(event, call, messageId) : null;
}

function normalizeCallForMessageId(
  event: ToolCallEvent,
  call: ToolCallItem,
  messageId: string,
): ToolActivityCall {
  const turnId = event.turn_id || "unknown-turn";
  const index = Number(call.index ?? 0);
  const iteration = Number(call.iteration ?? 0);
  const name = String(call.name || call.tool || "tool");
  const fingerprint = makeToolFingerprint(name, call.arguments ?? null);
  const status = resolveToolStatus(call.status, call.result, event.turn_ended_at);

  return {
    key: makeCallKey({ turnId, messageId, iteration, index, name, callId: call.call_id }),
    turnId,
    messageId,
    createdAt: callCreatedAt(call, event),
    model: event.model,
    index,
    iteration,
    name,
    arguments: call.arguments ?? null,
    result: call.result ?? null,
    status,
    error: call.is_error,
    turnEndedAt: event.turn_ended_at ?? undefined,
    fingerprint,
    callId: call.call_id,
    durationMs: callDurationMs(call),
    executingAt: sourceTimestampToIso(call.exec_started_at) ?? undefined,
    execTracked: call.exec_tracked === true,
    provider: call.provider,
    // TASK-344: carry SDK ids through history recall so sub-agent nesting
    // (and the origin chip) survive a reload/catch-up hydration.
    toolUseId: call.tool_use_id ?? undefined,
    parentToolUseId: call.parent_tool_use_id ?? undefined,
    responseId: call.response_id || undefined,
    textOffset: call.text_offset != null ? Number(call.text_offset) : undefined,
    reasoningOffset: call.reasoning_offset != null ? Number(call.reasoning_offset) : undefined,
    // TASK-305 (persistence): approval gate data from tool_call_records.
    approvalRequestId: call.approval_request_id ?? undefined,
    approvalStatus: call.approval_status ?? undefined,
    approvalResolvedByBot: call.approval_resolved_by_bot || undefined,
    approvalResolutionMessage: call.approval_resolution_message || undefined,
    preapproved: call.preapproved ?? undefined,
    resultMeta: normalizeToolResultMeta(call.result_meta),
    // TASK-977: durable per-call media from tool_call_records. Empty stays
    // undefined so the sticky merge never lets a media-less row erase a
    // live tool_end preview.
    ...optionalAttachments(call.attachments),
  };
}

function optionalAttachments(raw: unknown): { attachments?: MessageAttachment[] } {
  const attachments = normalizeHistoryAttachments(raw);
  return attachments.length > 0 ? { attachments } : {};
}

type StreamingToolCallUpsertInput = {
  key?: string;
  messageId: string;
  turnId?: string;
  createdAt?: string;
  model?: string;
  index?: number;
  iteration?: number;
  name: string;
  arguments?: unknown;
  result?: unknown;
  status?: "pending" | "completed" | "interrupted";
  /** Tool failed (SDK ToolResultBlock.is_error). */
  error?: boolean;
  callId?: string;
  durationMs?: number;
  provider?: string;
  /** SDK tool_use id (toolu_…) — see ToolActivityCall.toolUseId. Threaded
   *  through so the live AskUserQuestion card carries the same id the
   *  pending-question row is keyed by (TASK-269). */
  toolUseId?: string;
  /** SDK parent_tool_use_id — see ToolActivityCall.parentToolUseId. Threaded
   *  through so a sub-agent's child card knows its parent Agent card (TASK-344). */
  parentToolUseId?: string;
  /** TASK-2110: see ToolActivityCall.responseId. */
  responseId?: string;
  /** Chars of assistant text before this tool (interleaved transcript). */
  textOffset?: number;
  reasoningOffset?: number;
  /** TASK-483: screenshot attachments from the tool_end event. */
  attachments?: MessageAttachment[];
  resultMeta?: ToolResultMeta;
  /** TASK-1095: see ToolActivityCall.execTracked. */
  execTracked?: boolean;
  /** TASK-3670: see ToolActivityCall.argsSeq. */
  argsSeq?: number;
};

function findLatestMatchingIndex(
  calls: ToolActivityCall[],
  predicate: (call: ToolActivityCall) => boolean,
): number {
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    if (predicate(calls[i])) return i;
  }
  return -1;
}

function mergeCall(base: ToolActivityCall, update: Partial<ToolActivityCall>): ToolActivityCall {
  return {
    ...base,
    ...update,
    arguments: update.arguments !== undefined ? update.arguments : base.arguments,
    result: (update.result != null) ? update.result : base.result,
    // A stale history response or duplicate tool_start must not reopen a call,
    // including completed calls that produced no result.
    status: mergeToolStatus(base.status, resolveToolStatus(update.status, update.result)),
    // Sticky failure flag: a tool_end carries the authoritative is_error; later
    // partial updates (e.g. a duration-only patch) omit it and must not clobber
    // it back to undefined. `??` keeps an explicit false too (false ?? x = false).
    error: update.error ?? base.error,
    callId: update.callId ?? base.callId,
    turnEndedAt: update.turnEndedAt ?? base.turnEndedAt,
    durationMs: update.durationMs ?? base.durationMs,
    // Identity field: once a card has the SDK tool_use id, never let a
    // later upsert that lacks it (e.g. the per-stream pending card, which
    // only knows the OpenAI call_id) clobber it back to undefined.
    toolUseId: update.toolUseId ?? base.toolUseId,
    // Same idempotency for the sub-agent parent link (TASK-344): tool_start
    // carries it; a later result/duration-only patch omits it and must not
    // clobber the nesting relationship back to undefined.
    parentToolUseId: update.parentToolUseId ?? base.parentToolUseId,
    // TASK-2110: response membership is identity — the first known value wins,
    // so a replay lacking it or a contradictory late value never moves a tool.
    responseId: base.responseId ?? update.responseId,
    // Same idempotency for the interleave offset: keep the first non-null value.
    textOffset: update.textOffset ?? base.textOffset,
    reasoningOffset: update.reasoningOffset ?? base.reasoningOffset,
    // Sticky pre-approved flag (TASK-305): the `tool_preapproved` event can
    // land before or after a tool_end upsert; once true, never let a later
    // update that omits it clobber the gold/lock affordance back off.
    preapproved: update.preapproved || base.preapproved,
    // Sticky resolver (TASK-1609): the live approval_resolved event names the
    // grant holder; a history row read before that row was enriched omits it.
    approvalResolvedByBot: update.approvalResolvedByBot ?? base.approvalResolvedByBot,
    approvalResolutionMessage: update.approvalResolutionMessage ?? base.approvalResolutionMessage,
    // TASK-1095: first execution stamp wins; a history row lacking it (or a
    // later partial patch) must neither clear it nor flip the card to queued.
    executingAt: base.executingAt ?? update.executingAt,
    execTracked: update.execTracked || base.execTracked,
    // Same idempotency for provider: the HTTP-stream OpenAI-delta path
    // creates cards with `provider: undefined` (it only knows the OpenAI
    // call shape, not which backend produced it).  The SSE tool_event
    // carries the authoritative provider ("codex" / "claude-code" / …).
    // Without this guard, a later spread of an undefined-provider update
    // would clobber that source metadata. Body routing is independent of
    // provider: ClaudeToolCallCard dispatches on the normalized tool name.
    provider: update.provider ?? base.provider,
    // Sticky media (TASK-483): tool_end stamps screenshot attachments once;
    // later partial patches (duration, history hydration) omit them and must
    // not clobber the inline thumbnail away.
    attachments: update.attachments ?? base.attachments,
    resultMeta: mergeToolResultMeta(base.resultMeta, update.resultMeta),
  };
}

export function upsertStreamingToolCall(
  existing: ToolActivityCall[],
  input: StreamingToolCallUpsertInput,
): ToolActivityCall[] {
  const name = String(input.name || "tool");
  const args = input.arguments ?? null;
  const result = input.result;
  const status = resolveToolStatus(input.status, result);
  const error = input.error;
  const fingerprint = makeToolFingerprint(name, args);

  const next = [...existing];
  let targetIndex = -1;

  // Primary match: callId (OpenAI-compatible call ID)
  if (input.callId) {
    targetIndex = next.findIndex((call) => call.callId === input.callId);
  }

  // Secondary match: explicit key
  if (targetIndex < 0 && input.key) {
    targetIndex = next.findIndex((call) => call.key === input.key);
  }

  // Fallback: fingerprint / name matching
  // Skip when callId provided — new callId = new call, never merge by fingerprint.
  if (targetIndex < 0 && !input.callId) {
    const sameFingerprint = (call: ToolActivityCall) =>
      call.name === name && (call.fingerprint || makeToolFingerprint(call.name, call.arguments)) === fingerprint;
    // Match by name + iteration + index — this uniquely identifies a logical call
    // across channels (HTTP stream vs SSE may assign different callIds to the same call).
    const inputIdx = Number(input.index ?? 0);
    const inputIter = Number(input.iteration ?? 0);
    const sameCallSlot = (call: ToolActivityCall) =>
      call.name === name && call.iteration === inputIter && call.index === inputIdx;

    if (status !== "pending") {
      targetIndex = findLatestMatchingIndex(next, (call) => sameFingerprint(call) && call.status !== "completed");
      if (targetIndex < 0) {
        targetIndex = findLatestMatchingIndex(next, sameFingerprint);
      }
      if (targetIndex < 0) {
        targetIndex = findLatestMatchingIndex(next, (call) => sameCallSlot(call) && call.status !== "completed");
      }
      if (targetIndex < 0) {
        targetIndex = findLatestMatchingIndex(next, sameCallSlot);
      }
    } else {
      targetIndex = findLatestMatchingIndex(next, (call) => sameFingerprint(call) && call.status === "pending");
      if (targetIndex < 0) {
        targetIndex = findLatestMatchingIndex(next, (call) => sameCallSlot(call) && call.status === "pending");
      }
    }
  }

  if (targetIndex >= 0) {
    next[targetIndex] = mergeCall(next[targetIndex], {
      createdAt: input.createdAt || next[targetIndex].createdAt,
      model: input.model ?? next[targetIndex].model,
      index: Number(input.index ?? next[targetIndex].index),
      iteration: Number(input.iteration ?? next[targetIndex].iteration),
      arguments: args,
      result,
      status,
      error,
      fingerprint,
      callId: input.callId ?? next[targetIndex].callId,
      durationMs: input.durationMs ?? next[targetIndex].durationMs,
      provider: input.provider ?? next[targetIndex].provider,
      toolUseId: input.toolUseId ?? next[targetIndex].toolUseId,
      parentToolUseId: input.parentToolUseId ?? next[targetIndex].parentToolUseId,
      responseId: input.responseId,
      textOffset: input.textOffset ?? next[targetIndex].textOffset,
      reasoningOffset: input.reasoningOffset ?? next[targetIndex].reasoningOffset,
      attachments: input.attachments ?? next[targetIndex].attachments,
      resultMeta: mergeToolResultMeta(next[targetIndex].resultMeta, input.resultMeta),
      execTracked: input.execTracked,
      ...("argsSeq" in input ? { argsSeq: input.argsSeq } : {}),
    });
    return next;
  }

  const generatedKey =
    input.key ||
    `stream:${input.messageId}:${Date.now()}:${Math.max(0, next.length)}:${name}:${fingerprint.slice(0, 32)}`;

  next.push({
    key: generatedKey,
    turnId: input.turnId || "stream-turn",
    messageId: input.messageId,
    createdAt: input.createdAt || new Date().toISOString(),
    model: input.model,
    index: Number(input.index ?? next.length + 1),
    iteration: Number(input.iteration ?? 1),
    name,
    arguments: args,
    result: result ?? null,
    status,
    error,
    fingerprint,
    callId: input.callId,
    durationMs: input.durationMs,
    provider: input.provider,
    toolUseId: input.toolUseId,
    parentToolUseId: input.parentToolUseId,
    responseId: input.responseId,
    textOffset: input.textOffset,
    reasoningOffset: input.reasoningOffset,
    attachments: input.attachments,
    resultMeta: input.resultMeta,
    execTracked: input.execTracked,
    ...(input.argsSeq != null ? { argsSeq: input.argsSeq } : {}),
  });

  return mergeActivityCalls([], next);
}

export function mapToolEventsByMessageId(events: ToolCallEvent[]): Record<string, ToolActivityCall[]> {
  const byMessage: Record<string, ToolActivityCall[]> = {};
  const seen = new Set<string>();

  for (const event of events) {
    for (const call of event.tool_calls || []) {
      const normalized = normalizeCall(event, call);
      if (!normalized || seen.has(normalized.key)) continue;
      seen.add(normalized.key);
      if (!byMessage[normalized.messageId]) byMessage[normalized.messageId] = [];
      byMessage[normalized.messageId].push(normalized);
    }
  }

  for (const messageId of Object.keys(byMessage)) {
    byMessage[messageId].sort((a, b) => {
      if (a.iteration !== b.iteration) return a.iteration - b.iteration;
      if (a.index !== b.index) return a.index - b.index;
      return asTimestamp(a.createdAt) - asTimestamp(b.createdAt);
    });
  }

  return byMessage;
}

export function mapToolEventsByHistoryMessages(
  events: ToolCallEvent[],
  messages: HistoryMessageRef[],
): Record<string, ToolActivityCall[]> {
  const byMessage: Record<string, ToolActivityCall[]> = {};
  const seen = new Set<string>();

  const indexedMessages = messages
    .map((message) => ({
      id: message.id || "",
      role: typeof message.role === "string" ? message.role.toLowerCase() : "",
      ts: asEpochSeconds(message.timestamp),
    }))
    .filter((message) => Boolean(message.id));

  const validMessageIds = new Set(indexedMessages.map((message) => message.id));
  // Build a prefix index so turn-log fallback messages (id = "turn-xxx-user") can
  // be found when the tool-call event only carries turn_id = "turn-xxx".
  const turnIdToMessageId = new Map<string, string>();
  for (const message of indexedMessages) {
    const dashIdx = message.id.lastIndexOf("-");
    if (dashIdx > 0) {
      const prefix = message.id.slice(0, dashIdx);
      if (!turnIdToMessageId.has(prefix)) {
        turnIdToMessageId.set(prefix, message.id);
      }
      // Prefer user message as anchor
      if (message.role === "user") {
        turnIdToMessageId.set(prefix, message.id);
      }
    }
  }

  const anchorToUserMessage = (messageId: string): string => {
    const index = indexedMessages.findIndex((message) => message.id === messageId);
    if (index < 0) return messageId;
    if (indexedMessages[index].role === "user") return messageId;
    for (let i = index; i >= 0; i -= 1) {
      if (indexedMessages[i].role === "user") return indexedMessages[i].id;
    }
    return messageId;
  };

  for (const event of events) {
    let resolvedMessageId = "";

    if (event.message_id && validMessageIds.has(event.message_id)) {
      resolvedMessageId = anchorToUserMessage(event.message_id);
    } else if (event.turn_id && indexedMessages.some((message) =>
      message.role === "user" && message.id === `${event.turn_id}-user`)) {
      // A completed turn-log-only row can outlive its canonical history page.
      // Exact turn ownership (not timestamp or another row's prefix) lets its
      // visible synthetic user host the persisted tool cards safely.
      resolvedMessageId = `${event.turn_id}-user`;
    } else if (!event.message_id && event.turn_id && validMessageIds.has(event.turn_id)) {
      // Chat may display legacy turn-log messages whose id IS the turn_id.
      resolvedMessageId = anchorToUserMessage(event.turn_id);
    } else if (!event.message_id && event.turn_id && turnIdToMessageId.has(event.turn_id)) {
      // Legacy turn-log messages have ids like "turn-xxx-user" — match by prefix.
      resolvedMessageId = anchorToUserMessage(turnIdToMessageId.get(event.turn_id)!);
    } else if (!event.message_id) {
      // A canonical ID outside the loaded page is not evidence of an identity
      // mismatch. It may belong to an older page or a different selected thread;
      // timestamp proximity cannot authorize attaching its tools to this page.
      // Keep the proximity fallback for legacy events with NO message identity.
      const eventTs = asEpochSeconds(event.message_timestamp ?? event.created_at);
      const eventRole = typeof event.message_role === "string" ? event.message_role.toLowerCase() : "";

      if (eventTs !== null) {
        const preferUser = eventRole !== "user";
        const candidates = indexedMessages.filter((message) => {
          if (message.ts === null) return false;
          if (preferUser && message.role === "user") return true;
          if (!eventRole) return true;
          return message.role === eventRole;
        });

        let bestId = "";
        let bestDistance = Number.POSITIVE_INFINITY;
        for (const candidate of candidates) {
          const distance = Math.abs((candidate.ts as number) - eventTs);
          if (distance < bestDistance) {
            bestDistance = distance;
            bestId = candidate.id;
          }
        }

        if (bestId && bestDistance <= 300) {
          resolvedMessageId = anchorToUserMessage(bestId);
        }
      }
    }

    if (!resolvedMessageId) continue;

    for (const call of event.tool_calls || []) {
      const normalized = normalizeCallForMessageId(event, call, resolvedMessageId);
      if (seen.has(normalized.key)) continue;
      seen.add(normalized.key);
      if (!byMessage[resolvedMessageId]) byMessage[resolvedMessageId] = [];
      byMessage[resolvedMessageId].push(normalized);
    }
  }

  for (const messageId of Object.keys(byMessage)) {
    byMessage[messageId].sort((a, b) => {
      if (a.iteration !== b.iteration) return a.iteration - b.iteration;
      if (a.index !== b.index) return a.index - b.index;
      return asTimestamp(a.createdAt) - asTimestamp(b.createdAt);
    });
  }

  return byMessage;
}

export function mergeActivityCalls(existing: ToolActivityCall[], incoming: ToolActivityCall[]): ToolActivityCall[] {
  const map = new Map<string, ToolActivityCall>();
  // Index: callId → key in map (for cross-source dedup)
  const callIdToKey = new Map<string, string>();

  // Index: name+iteration → key in map (for cross-channel dedup when HTTP
  // stream and SSE have different callIds for the same logical tool call).
  // Uses a Map<string, string[]> to handle multiple calls with the same
  // name in the same iteration (matched in order).
  const nameIterToKeys = new Map<string, string[]>();
  const nameIterKey = (call: ToolActivityCall) => `${call.name}:${call.iteration}`;

  const addCall = (call: ToolActivityCall) => {
    // Check if an entry with the same callId already exists (different key, same logical call)
    if (call.callId && callIdToKey.has(call.callId)) {
      const existingKey = callIdToKey.get(call.callId)!;
      const existingCall = map.get(existingKey)!;
      // Merge: prefer completed over pending, preserve all fields
      const merged = mergeCall(existingCall, call);
      map.delete(existingKey);
      callIdToKey.delete(call.callId);
      map.set(merged.key, merged);
      if (merged.callId) callIdToKey.set(merged.callId, merged.key);
      return;
    }
    // Cross-channel dedup: HTTP stream and SSE may assign different callIds
    // to the same logical tool call (HTTP gets tc.id from the LLM delta,
    // SSE gets call_id from the backend — which may generate its own UUID).
    // Match by name + iteration when one side is still pending.
    const niKey = nameIterKey(call);
    const niCandidates = nameIterToKeys.get(niKey);
    if (niCandidates) {
      for (let i = 0; i < niCandidates.length; i++) {
        const existingCall = map.get(niCandidates[i]);
        // Skip name+iteration merge when both sides have distinct callIds —
        // they are genuinely different tool calls that happen to share a name.
        if (existingCall && (existingCall.status === "pending" || call.status === "pending")
            && !(call.callId && existingCall.callId && call.callId !== existingCall.callId)) {
          const merged = mergeCall(existingCall, call);
          map.delete(niCandidates[i]);
          if (existingCall.callId) callIdToKey.delete(existingCall.callId);
          niCandidates.splice(i, 1);
          map.set(merged.key, merged);
          if (merged.callId) callIdToKey.set(merged.callId, merged.key);
          niCandidates.push(merged.key);
          return;
        }
      }
    }
    // Also check by name+status for entries without callId (a tool_end with no call id)
    if (!call.callId && call.status === "completed") {
      for (const [key, existing] of map) {
        if (existing.name === call.name && existing.status === "pending" && !existing.callId) {
          const merged = mergeCall(existing, call);
          map.delete(key);
          map.set(merged.key, merged);
          return;
        }
      }
    }
    map.set(call.key, call);
    if (call.callId) callIdToKey.set(call.callId, call.key);
    const niKeys = nameIterToKeys.get(niKey) || [];
    niKeys.push(call.key);
    nameIterToKeys.set(niKey, niKeys);
  };

  for (const call of coalesceSdkToolCalls([...existing, ...incoming], mergeCall)) addCall(call);

  return Array.from(map.values()).sort((a, b) => {
    if (a.iteration !== b.iteration) return a.iteration - b.iteration;
    if (a.index !== b.index) return a.index - b.index;
    return asTimestamp(a.createdAt) - asTimestamp(b.createdAt);
  });
}
