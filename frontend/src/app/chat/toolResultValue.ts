import type { ToolResultMeta } from "./activity/toolResultApi";

export type SensedToolResult =
  | { kind: "json"; value: unknown; text: string }
  | { kind: "text"; text: string };

/** Hide an echoed response prompt only when it exactly duplicates the request. */
export function omitRedundantPrompt(value: unknown, request: unknown): unknown {
  const resultRecord = asRecord(value);
  const requestRecord = asRecord(request);
  if (
    !resultRecord ||
    !requestRecord ||
    typeof resultRecord.prompt !== "string" ||
    resultRecord.prompt !== requestRecord.prompt
  ) {
    return value;
  }

  const rest = { ...resultRecord };
  delete rest.prompt;
  return rest;
}

const PAYLOAD_KEYS = [
  "aggregated",
  "text",
  "content",
  "output",
  "stdout",
  "data",
  "value",
  "message",
  "result",
] as const;

/** Keys that only describe the wrapper. Any other key beside a payload is part of the answer. */
const WRAPPER_KEYS = new Set(["type", "media_type", "mime_type", "mimeType", "annotations", "_meta"]);
const SUCCESS_FLAGS = new Set(["success", "ok"]);
const FAILURE_FLAGS = new Set(["is_error", "isError"]);

/** True when `payloadKey` is all the record says, so unwrapping it hides nothing. */
function isOnlyPayload(record: Record<string, unknown>, payloadKey: string): boolean {
  return Object.entries(record).every(([key, value]) =>
    key === payloadKey || WRAPPER_KEYS.has(key)
    || value === undefined || value === null || value === ""
    || (SUCCESS_FLAGS.has(key) && value === true)
    || (FAILURE_FLAGS.has(key) && value === false)
    || (key === "exit_code" && value === 0)
    // `aggregated` already holds both streams.
    || (payloadKey === "aggregated" && (key === "stdout" || key === "stderr"))
    // An MCP result's `structuredContent` repeats its `content` blocks.
    || (payloadKey === "content" && key === "structuredContent"));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value ?? null, null, 2);
  } catch {
    return String(value ?? "");
  }
}

function parseJson(value: string): unknown | null {
  const trimmed = value.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

/** Decode the available part of a text block's string, not its missing suffix. */
function truncatedMcpText(value: string): string | null {
  const match = /^\s*\{\s*(?:"type"\s*:\s*"text"\s*,\s*)?"text"\s*:\s*"/.exec(value);
  if (!match) return null;
  const start = match[0].length;
  let end = start;
  for (let i = start; i < value.length; i++) {
    const char = value[i];
    if (char === '"') return null; // complete first block: don't hide subsequent blocks
    if (char === "\\") {
      const escape = value[++i];
      if (escape === "u") {
        if (i + 5 > value.length) break;
        if (!/^[0-9a-fA-F]{4}$/.test(value.slice(i + 1, i + 5))) return null;
        i += 4;
      } else if (!escape) {
        break;
      } else if (!'"\\/bfnrt'.includes(escape)) {
        return null;
      }
    }
    end = i + 1;
  }
  if (end === start) return null;
  try { return JSON.parse(`"${value.slice(start, end)}"`) as string; } catch { return null; }
}

/** Parse whole blocks plus the unfinished text block in a bounded MCP preview.
 * Never feed an incomplete JSON object to the tree or discard earlier blocks. */
function truncatedMcpBlocks(value: string): SensedToolResult | null {
  if (!/^\s*\[/.test(value)) return null;
  const blocks: unknown[] = [];
  let index = value.indexOf("[") + 1;
  while (index < value.length) {
    while (/\s/.test(value[index] ?? "")) index++;
    if (value[index] === ",") { index++; continue; }
    if (value[index] === "]") return null; // a complete array should use the normal parser
    if (value[index] !== "{") return null;
    const start = index;
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (; index < value.length; index++) {
      const char = value[index];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === "{") depth++;
      else if (char === "}" && --depth === 0) break;
    }
    if (index === value.length) {
      const text = truncatedMcpText(value.slice(start));
      if (text !== null) blocks.push({ type: "text", text });
      else if (blocks.length === 0) return null;
      break;
    }
    try { blocks.push(JSON.parse(value.slice(start, ++index))); } catch { return null; }
  }
  if (!isMcpContentBlockArray(blocks)) return null;
  return sensePayloads(contentBlockPayloads(blocks));
}

function isMcpContentBlockArray(value: unknown[]): boolean {
  return value.length > 0 && value.every((item) => {
    if (typeof item === "string") return true;
    const record = asRecord(item);
    return !!record && (typeof record.type === "string" || typeof record.media_type === "string");
  });
}

function contentBlockPayloads(blocks: unknown[]): unknown[] {
  const payloads: unknown[] = [];
  for (const block of blocks) {
    if (typeof block === "string") {
      payloads.push(block);
      continue;
    }

    const record = asRecord(block);
    if (!record) continue;
    const key = PAYLOAD_KEYS.find((name) => record[name] !== undefined && record[name] !== null);
    // A picture left out of the saved result; its tile shows it.
    if (!key && record.omitted === true) continue;
    // A record that says more than its payload (a status, an error) stays whole.
    payloads.push(key && isOnlyPayload(record, key) ? record[key] : record);
  }
  return payloads;
}

function sensePayloads(payloads: unknown[]): SensedToolResult | null {
  const sensed = payloads
    .map((payload) => senseToolResult(payload))
    .filter((value) => value.text.trim().length > 0);
  if (sensed.length === 0) return null;
  if (sensed.length === 1) return sensed[0];

  if (sensed.every((value) => value.kind === "json")) {
    const value = sensed.map((item) => item.value);
    return { kind: "json", value, text: stringify(value) };
  }

  return { kind: "text", text: sensed.map((item) => item.text).join("\n") };
}

/**
 * Detect structured data in persisted tool results without requiring callers to
 * know the transport wrapper. In particular, Claude SDK MCP results commonly
 * arrive as a content-block array whose text block contains another JSON string.
 */
export function senseToolResult(value: unknown, meta?: ToolResultMeta): SensedToolResult {
  if (typeof value === "string") {
    const parsed = parseJson(value);
    if (parsed !== null) return senseToolResult(parsed);
    if (meta?.totalChars != null && meta.totalChars > value.length) {
      const blocks = truncatedMcpBlocks(value);
      if (blocks !== null) return blocks;
    }
    return { kind: "text", text: value };
  }

  if (Array.isArray(value)) {
    if (isMcpContentBlockArray(value)) {
      const sensed = sensePayloads(contentBlockPayloads(value));
      if (sensed) return sensed;
    }
    return { kind: "json", value, text: stringify(value) };
  }

  const record = asRecord(value);
  if (record) {
    if (Array.isArray(record.content) && isOnlyPayload(record, "content")) {
      const sensed = sensePayloads(contentBlockPayloads(record.content));
      if (sensed) return sensed;
    }

    for (const key of PAYLOAD_KEYS) {
      const payload = record[key];
      if (payload === undefined || payload === null) continue;
      if (!isOnlyPayload(record, key)) continue;
      if (typeof payload === "string") {
        if (payload.length === 0) continue;
        const parsed = parseJson(payload);
        return parsed !== null ? senseToolResult(parsed) : { kind: "text", text: payload };
      }
      if (typeof payload === "object") return senseToolResult(payload);
    }

    return { kind: "json", value, text: stringify(value) };
  }

  return { kind: "text", text: stringify(value) };
}
