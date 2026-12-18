/**
 * Shared, React-free parsing for tool-result renderers (TASK-1556).
 *
 * Tool results arrive as JSON text, MCP content blocks or `{result}`
 * wrappers, sometimes nested. `unwrapToolResult` peels those layers until a
 * value the caller recognizes turns up; a preview cut off mid-JSON finds
 * nothing, and the renderer falls back to the generic body.
 */

import { isMcpStyleToolName, normalizeToolName } from "../toolPresentation";

const MAX_DEPTH = 6;
const WRAPPER_KEYS = ["result", "structuredContent", "content", "text", "data"] as const;

export type Json = Record<string, unknown>;

export function asRecord(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function records(value: unknown): Json[] {
  return list(value).map(asRecord).filter((item): item is Json => item !== null);
}

/** Every item mapped through `row`, or null when any item is not a record
 * or `row` rejects it: an unrecognized row means the shape is not the one
 * this view knows, so the card falls back instead of silently dropping it. */
export function everyRow<T>(value: unknown, row: (item: Json) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const rows: T[] = [];
  for (const item of value) {
    const record = asRecord(item);
    const parsed = record ? row(record) : null;
    if (parsed === null) return null;
    rows.push(parsed);
  }
  return rows;
}

function parseJsonText(value: string): unknown {
  const trimmed = value.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return parseJsonLines(trimmed);
  }
}

/**
 * The chat-completions tool path joins an MCP list result's content blocks
 * with newlines, one JSON value per line (TASK-3397). Read that as the array
 * it came from; any line that isn't JSON means it isn't this shape.
 */
function parseJsonLines(text: string): unknown[] | undefined {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return undefined;
  const values: unknown[] = [];
  for (const line of lines) {
    try {
      values.push(JSON.parse(line));
    } catch {
      return undefined;
    }
  }
  return values;
}

/**
 * Find the first value `accept` recognizes inside JSON strings, MCP content
 * blocks and `{result}`-style wrappers. Plain strings are offered to `accept`
 * too, so markdown results (tasks_get_context) can be recognized.
 */
export function unwrapToolResult<T>(value: unknown, accept: (value: unknown) => T | null, depth = 0): T | null {
  if (depth > MAX_DEPTH || value == null) return null;
  const direct = accept(value);
  if (direct !== null) return direct;
  if (typeof value === "string") {
    const parsed = parseJsonText(value);
    return parsed === undefined ? null : unwrapToolResult(parsed, accept, depth + 1);
  }
  if (Array.isArray(value)) {
    // Only MCP content blocks ({type, text}) and JSON text wrap a result.
    // Any other array is data: the caller saw it whole and declined it, so
    // picking one member out would show a partial list as a complete one.
    if (!value.every((item) => typeof item === "string" || str(asRecord(item)?.type))) return null;
    for (const item of value) {
      const found = unwrapToolResult(item, accept, depth + 1);
      if (found !== null) return found;
    }
    return null;
  }
  const record = asRecord(value);
  if (!record) return null;
  for (const key of WRAPPER_KEYS) {
    if (record[key] == null) continue;
    const found = unwrapToolResult(record[key], accept, depth + 1);
    if (found !== null) return found;
  }
  return null;
}

/** Matcher for MCP tools by their bare name, on any server prefix. */
export function mcpTool(...names: string[]): (name: string) => boolean {
  const wanted = new Set(names);
  return (name) => isMcpStyleToolName(name) && wanted.has(normalizeToolName(name));
}

/** Tool arguments, unwrapped from a `{request: {...}}` envelope. */
export function toolArgs(args: unknown): Json {
  const record = asRecord(args) ?? {};
  return asRecord(record.request) ?? record;
}

/** The parsed result only once the call finished without an error. */
export function finishedResult<T>(call: { status?: string; error?: boolean; result?: unknown }, parse: (raw: unknown) => T | null): T | null {
  return call.status === "completed" && call.error !== true ? parse(call.result) : null;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function clip(value: string, max = 80): string {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export function humanize(value: string): string {
  const words = value.replace(/[_-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
