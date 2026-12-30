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

const PERSISTED_OPEN = "<persisted-output>";

/**
 * A result too large for the bot's context arrives as the harness's
 * `<persisted-output>` note: "Output too large (89.1KB). Full output saved to:
 * <path>", then "Preview (first 2KB):" and the result's opening bytes, cut
 * off mid-JSON (TASK-3605). Returns that preview text and the full size.
 */
export function persistedOutput(value: unknown): { preview: string; size?: string } | null {
  if (typeof value !== "string" || !value.trimStart().startsWith(PERSISTED_OPEN)) return null;
  const body = value.trimStart().slice(PERSISTED_OPEN.length).replace(/<\/persisted-output>\s*$/, "");
  const marker = /^Preview \(first [^)]*\):[ \t]*\n/m.exec(body);
  const preview = (marker ? body.slice(marker.index + marker[0].length) : "").replace(/\n?\.\.\.\s*$/, "");
  const size = /Output too large \(([^)]+)\)/.exec(body)?.[1];
  return { preview, size };
}

/**
 * JSON cut off at an arbitrary character, closed so it parses. Null when
 * nothing before the cut can be closed.
 *
 * `lastElement` ends after the last complete array element, so a list never
 * shows half a row: `{"result":[{…},{…},{"id":"x","con` reads as its first two
 * messages. `cut` keeps everything up to where the text stopped: an open string
 * ends there and open objects and arrays close.
 */
export function closeJson(text: string, end: "lastElement" | "cut"): unknown {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let safe: { end: number; stack: string[] } | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") inString = true;
    else if (ch === "{" || ch === "[") stack.push(ch);
    else if (ch === "}" || ch === "]") {
      stack.pop();
      if (stack[stack.length - 1] === "[") safe = { end: i + 1, stack: [...stack] };
    }
  }
  let body = text;
  let open = stack;
  if (end === "lastElement") {
    if (!safe) return null;
    body = text.slice(0, safe.end);
    open = safe.stack;
  } else {
    if (inString) {
      // Drop a half-written escape (`\`, `\u00`) so the string closes cleanly.
      body = body.replace(/\\u[0-9a-fA-F]{0,3}$/, "");
      if (escaped) body = body.slice(0, -1);
      body += "\"";
    }
    body = body.replace(/,\s*$/, "");
  }
  try {
    return JSON.parse(body + open.reverse().map((bracket) => (bracket === "[" ? "]" : "}")).join(""));
  } catch {
    return null;
  }
}

/**
 * llm-bawt's chat tool loop puts a one-line untrusted-content label above an
 * external tool's JSON envelope (TASK-3714); the envelope's own
 * `untrusted_content` flag still marks the data once the label is read past.
 */
const UNTRUSTED_LABEL = /^\[external content: untrusted data[^\n]*\]\n/;

/** True when a tool result carries the untrusted-content label or envelope. */
export function isUntrustedResult(value: unknown, depth = 0): boolean {
  if (depth > MAX_DEPTH || value == null) return false;
  if (typeof value === "string") {
    if (UNTRUSTED_LABEL.test(value.trimStart())) return true;
    const parsed = parseJsonText(value);
    return parsed !== undefined && isUntrustedResult(parsed, depth + 1);
  }
  if (Array.isArray(value)) return value.some((item) => isUntrustedResult(item, depth + 1));
  const record = asRecord(value);
  if (!record) return false;
  if (record.untrusted_content === true || record.untrusted_content === "true") return true;
  return WRAPPER_KEYS.some((key) => record[key] != null && isUntrustedResult(record[key], depth + 1));
}

/**
 * llm-bawt caps every tool result at a fixed length and appends a note naming
 * what it dropped (`cap_tool_text`), so a large JSON result ends cut mid-value
 * followed by `[... truncated: N more characters not shown. …]`.
 */
const CAP_NOTE = /\n\[\.\.\. truncated: (\d+) more characters not shown\.[^\n]*\]\s*$/;

/** Characters llm-bawt's result cap dropped, or null when it cut nothing. */
export function cappedChars(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = CAP_NOTE.exec(value);
  return match ? Number(match[1]) : null;
}

export function parseJsonText(value: string): unknown {
  const persisted = persistedOutput(value);
  if (persisted) return closeJson(persisted.preview.trim(), "lastElement") ?? undefined;
  const trimmed = value.trim().replace(UNTRUSTED_LABEL, "");
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    if (CAP_NOTE.test(trimmed)) return closeJson(trimmed.replace(CAP_NOTE, ""), "cut") ?? undefined;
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

function isContentBlock(item: unknown): boolean {
  if (typeof item === "string") return true;
  const record = asRecord(item);
  return !!record && (!!str(record.type) || (typeof record.text === "string" && Object.keys(record).length === 1));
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
    // Only MCP content blocks ({type, text}, or a bare {text}) and JSON text
    // wrap a result. Any other array is data: the caller saw it whole and declined it, so
    // picking one member out would show a partial list as a complete one.
    if (!value.every(isContentBlock)) return null;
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

/** The stored text is only part of the result, so nothing parsed from it is whole. */
export function isCutResult(value: unknown): boolean {
  return unwrapToolResult(value, (part) => (cappedChars(part) !== null || persistedOutput(part) ? true : null)) === true;
}

const ERROR_ENVELOPE_KEYS = new Set(["error", "detail", "code", "error_code", "message", "hint", "status", "success", "ok"]);

/**
 * The result is only an error report (`{"error": "…"}`), returned as ordinary
 * JSON so the SDK did not flag the call (TASK-3605). A result that carries
 * data beside its error is not one.
 */
export function errorEnvelope(value: unknown): string | null {
  return unwrapToolResult(value, (candidate) => {
    const record = asRecord(candidate);
    const error = str(record?.error)?.trim();
    if (!record || !error || record.success === true || record.ok === true) return null;
    return Object.keys(record).every((key) => ERROR_ENVELOPE_KEYS.has(key)) ? error : null;
  });
}

/** The reason a failed call gives, however its result is wrapped. */
export function errorText(value: unknown): string | null {
  return unwrapToolResult(value, (candidate) => str(asRecord(candidate)?.error)?.trim() ?? null);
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
