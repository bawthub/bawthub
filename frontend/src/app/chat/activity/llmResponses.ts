/**
 * TASK-2110: per-LLM-response records (one per provider response id) that
 * label tool groups. Live `llm_response` events and the `responses` arrays on
 * `/v1/tool-calls` and `/v1/turn-logs/{id}` all feed ONE idempotent merge, so
 * hard refresh, reconnect replay and duplicate delivery converge on the same
 * record: identity and ordinal never change once known, usage counters are
 * max-merged (never summed), and state only moves toward final.
 */
import { create } from "zustand";
import { formatDuration as formatChatDuration } from "../chatTimestamps";
import type { ToolActivityCall } from "./agentActivity";
import { toolReaderKey } from "../toolIdentity";

export type LlmUsageState = "provisional" | "partial" | "final";

export interface LlmResponseUsage {
  /** Normalized input: fresh + cache read + cache write. */
  inputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** Present only when the backend saw a terminal frame for this response. */
  outputTokens?: number;
}

export interface LlmResponseInfo {
  responseId: string;
  hostParent?: string;
  /** Server-derived from persisted first-seen order within (turn, host parent). */
  ordinal?: number;
  model?: string;
  usage: LlmResponseUsage;
  usageState: LlmUsageState;
  /**
   * TASK-2114: bridge-measured wait before the model's first event (from the
   * turn start or the last tool result handed back), and its streaming time.
   * Includes Claude Code overhead and SDK retries. Absent when unknown.
   */
  waitMs?: number;
  streamMs?: number;
}

/** A wait this long is lag worth noticing. */
export const SLOW_WAIT_MS = 20_000;

const STATE_RANK: Record<LlmUsageState, number> = { provisional: 0, partial: 1, final: 2 };
const TURN_CAP = 400;

const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const text = (s: unknown): string | undefined => (typeof s === "string" && s ? s : undefined);

/** Parse one wire record (live event or history row); null when unusable. */
export function parseLlmResponse(raw: unknown): LlmResponseInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const responseId = text(r.response_id);
  if (!responseId) return null;
  const u = (r.usage && typeof r.usage === "object" ? r.usage : {}) as Record<string, unknown>;
  const usage: LlmResponseUsage = {};
  if (count(u.input_tokens)) usage.inputTokens = u.input_tokens;
  if (count(u.cache_read_tokens)) usage.cacheReadTokens = u.cache_read_tokens;
  if (count(u.cache_write_tokens)) usage.cacheWriteTokens = u.cache_write_tokens;
  if (count(u.output_tokens)) usage.outputTokens = u.output_tokens;
  const state = r.usage_state;
  return {
    responseId,
    hostParent: text(r.host_parent),
    ordinal: count(r.ordinal) && r.ordinal > 0 ? r.ordinal : undefined,
    model: text(r.model),
    usage,
    usageState: state === "final" || state === "partial" ? state : "provisional",
    ...(count(r.wait_ms) ? { waitMs: r.wait_ms } : {}),
    ...(count(r.stream_ms) ? { streamMs: r.stream_ms } : {}),
  };
}

/** Idempotent merge: identity/ordinal first-known wins, counters max, state monotonic. */
export function mergeLlmResponse(prev: LlmResponseInfo | undefined, next: LlmResponseInfo): LlmResponseInfo {
  if (!prev) return next;
  const usage: LlmResponseUsage = { ...prev.usage };
  for (const key of ["inputTokens", "cacheReadTokens", "cacheWriteTokens", "outputTokens"] as const) {
    const value = next.usage[key];
    if (value !== undefined && (usage[key] === undefined || value > usage[key]!)) usage[key] = value;
  }
  return {
    responseId: prev.responseId,
    hostParent: prev.hostParent ?? next.hostParent,
    ordinal: prev.ordinal ?? next.ordinal,
    model: prev.model ?? next.model,
    usage,
    usageState: STATE_RANK[next.usageState] > STATE_RANK[prev.usageState] ? next.usageState : prev.usageState,
    ...((prev.waitMs ?? next.waitMs) !== undefined ? { waitMs: prev.waitMs ?? next.waitMs } : {}),
    ...((prev.streamMs ?? next.streamMs) !== undefined ? { streamMs: prev.streamMs ?? next.streamMs } : {}),
  };
}

const sameInfo = (a: LlmResponseInfo, b: LlmResponseInfo) =>
  a.ordinal === b.ordinal && a.model === b.model && a.usageState === b.usageState
  && a.hostParent === b.hostParent && a.waitMs === b.waitMs && a.streamMs === b.streamMs
  && a.usage.inputTokens === b.usage.inputTokens && a.usage.outputTokens === b.usage.outputTokens
  && a.usage.cacheReadTokens === b.usage.cacheReadTokens && a.usage.cacheWriteTokens === b.usage.cacheWriteTokens;

interface LlmResponseState {
  byTurn: Record<string, Record<string, LlmResponseInfo>>;
  ingest: (turnId: string | null | undefined, rows: unknown[] | null | undefined) => void;
}

export const useLlmResponseStore = create<LlmResponseState>((set) => ({
  byTurn: {},
  ingest: (turnId, rows) => {
    if (!turnId || !Array.isArray(rows) || rows.length === 0) return;
    set((state) => {
      const current = state.byTurn[turnId] ?? {};
      let changed: Record<string, LlmResponseInfo> | null = null;
      for (const row of rows) {
        const info = parseLlmResponse(row);
        if (!info) continue;
        const prev = (changed ?? current)[info.responseId];
        const merged = mergeLlmResponse(prev, info);
        if (prev && sameInfo(prev, merged)) continue;
        changed = { ...(changed ?? current), [info.responseId]: merged };
      }
      if (!changed) return state;
      const byTurn = { ...state.byTurn };
      delete byTurn[turnId];
      byTurn[turnId] = changed; // re-insert: insertion order doubles as recency
      const keys = Object.keys(byTurn);
      for (let i = 0; i < keys.length - TURN_CAP; i += 1) delete byTurn[keys[i]];
      return { byTurn };
    });
  },
}));

/** Feed every `responses` array a tool-call/turn-log read model returned. */
export function ingestLlmResponsesFromEvents(events: Array<{ turn_id?: string; responses?: unknown[] }>): void {
  const { ingest } = useLlmResponseStore.getState();
  for (const event of events) ingest(event.turn_id, event.responses);
}

export function useLlmResponse(turnId: string, responseId: string | undefined): LlmResponseInfo | undefined {
  return useLlmResponseStore((s) => (responseId ? s.byTurn[turnId]?.[responseId] : undefined));
}

/**
 * Response boundaries for one rendering scope (top-level turn calls, or one
 * subagent's children). A divider goes before the FIRST call of each response
 * in scope order; a response that continues after narration gets no second
 * divider. Calls without a responseId (legacy/unsupported) get none.
 */
export interface ResponseScope {
  /** responseId -> stable reader key of its first call in this scope. */
  firstCall: Map<string, string>;
  /** responseId -> number of tool calls it requested in this scope. */
  toolCount: Map<string, number>;
}

export function buildResponseScope(calls: readonly ToolActivityCall[]): ResponseScope {
  const firstCall = new Map<string, string>();
  const toolCount = new Map<string, number>();
  for (const call of calls) {
    if (!call.responseId) continue;
    if (!firstCall.has(call.responseId)) firstCall.set(call.responseId, toolReaderKey(call));
    toolCount.set(call.responseId, (toolCount.get(call.responseId) ?? 0) + 1);
  }
  return { firstCall, toolCount };
}

/** The response id `call` opens (it is that response's first call in scope), else undefined. */
export function responseStartOf(call: ToolActivityCall, scope: ResponseScope | undefined): string | undefined {
  return scope && call.responseId && scope.firstCall.get(call.responseId) === toolReaderKey(call)
    ? call.responseId : undefined;
}

/** Split an ordered run into segments that each start at a response boundary. */
export function splitAtResponseStarts<T>(
  items: readonly T[],
  getCall: (item: T) => ToolActivityCall,
  scope: ResponseScope | undefined,
): Array<{ startsResponse?: string; items: T[] }> {
  const segments: Array<{ startsResponse?: string; items: T[] }> = [];
  for (const item of items) {
    const starts = responseStartOf(getCall(item), scope);
    if (starts || segments.length === 0) {
      segments.push({ startsResponse: starts, items: [item] });
    } else {
      segments[segments.length - 1].items.push(item);
    }
  }
  return segments;
}

/** Response timings: the shared chat formatter, but a measured zero reads "0ms". */
export function formatDuration(ms: number): string {
  return formatChatDuration(ms) || "0ms";
}

export function formatTokenCount(n: number): string {
  if (n >= 999_950) return `${(n / 1_000_000).toFixed(n >= 9_995_000 ? 0 : 1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 99_950 ? 0 : 1)}k`;
  return String(n);
}

/**
 * Cache hit rate for one response: cache read ÷ total prompt tokens. The wire
 * `input_tokens` is already the total (fresh + cache read + cache write), on
 * Anthropic direct and the OpenAI proxy alike, so it is the denominator as-is.
 * Undefined when cache use is unknown or absent (no read and no write), so the
 * line never shows a made-up 0%. Never rounds a partial hit up to 100% or a
 * real hit down to 0%.
 */
export function cacheHitPercent(usage: LlmResponseUsage | undefined): number | undefined {
  const total = usage?.inputTokens;
  const read = usage?.cacheReadTokens;
  if (!total || read === undefined) return undefined;
  if (read === 0 && !usage?.cacheWriteTokens) return undefined;
  const pct = Math.round((100 * Math.min(read, total)) / total);
  if (pct === 100 && read < total) return 99;
  if (pct === 0 && read > 0) return 1;
  return pct;
}
