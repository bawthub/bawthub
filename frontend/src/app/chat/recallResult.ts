/**
 * TASK-1519: read-only view model for the `context_recall` MCP tool.
 *
 * The tool returns a machine-readable packet (status, findings, coverage …)
 * that reaches the chat wrapped in transport layers: `{"result": "<json>"}`
 * from the MCP server, sometimes inside SDK content blocks
 * (`[{type: "text", text: …}]`). This module unwraps those layers and
 * validates the packet so the card can render it as evidence. It never
 * rewrites the stored payload; the raw value stays available for debugging.
 */

import { isMcpStyleToolName, normalizeToolName } from "./toolPresentation";

export type RecallStatus = "ok" | "partly_answered" | "partial" | "insufficient_evidence" | "no_match" | "error" | "unknown";

export interface RecallFinding {
  source: string;
  id: string;
  quote: string;
  sourceBot?: string;
  sessionId?: string;
  at?: string;
  follows?: string;
  reviewRef?: string;
  startChar?: number;
  /** Stable, copyable reference: `<source>:<id>` plus `@<start_char>`. */
  citation: string;
}

export interface RecallCoverage {
  source: string;
  status: string;
  records?: number;
  headFallbacks?: number;
  withheld?: number;
  errorCode?: string;
}

export interface RecallPacket {
  status: RecallStatus;
  /** The status string exactly as the tool sent it. */
  rawStatus: string;
  errorCode?: string;
  findings: RecallFinding[];
  /** Finding entries that were present but not displayable (wrong shape). */
  malformedFindings: number;
  coverage: RecallCoverage[];
  /** Parts of the question the findings do not answer. */
  missing: string[];
  uncertainty?: string;
  scope?: string;
  truncated: boolean;
  rejectedFindings: number;
  handle?: string;
  elapsedMs?: number;
  /** The decoded packet, for the raw-data disclosure. */
  value: Record<string, unknown>;
}

export interface RecallRequest {
  query?: string;
  sources: string[];
  taskIds: string[];
  handle?: string;
  outputTokens?: number;
}

const MAX_UNWRAP_DEPTH = 6;
const WRAPPER_KEYS = ["result", "structuredContent", "content", "text", "data"] as const;
const KNOWN_STATUSES: ReadonlySet<string> = new Set(["ok", "partly_answered", "partial", "insufficient_evidence", "no_match", "error"]);

export function isRecallToolName(name: string): boolean {
  return isMcpStyleToolName(name) && normalizeToolName(name) === "context_recall";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && !!item.trim()) : [];
}

function parseJsonText(value: string): unknown | undefined {
  const trimmed = value.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

function isPacketShape(record: Record<string, unknown>): boolean {
  return typeof record.status === "string" && Array.isArray(record.findings);
}

/** Find the recall packet inside any mix of JSON strings, `{result}` wrappers
 * and MCP content blocks. Returns null when no packet is present (including a
 * preview cut off mid-JSON). */
export function unwrapRecallPacket(value: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > MAX_UNWRAP_DEPTH || value == null) return null;
  if (typeof value === "string") {
    const parsed = parseJsonText(value);
    return parsed === undefined ? null : unwrapRecallPacket(parsed, depth + 1);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = unwrapRecallPacket(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const record = asRecord(value);
  if (!record) return null;
  if (isPacketShape(record)) return record;
  for (const key of WRAPPER_KEYS) {
    if (record[key] == null) continue;
    const found = unwrapRecallPacket(record[key], depth + 1);
    if (found) return found;
  }
  return null;
}

export function recallCitation(source: string, id: string, startChar?: number): string {
  return `${source}:${id}${startChar != null ? `@${startChar}` : ""}`;
}

function parseFinding(value: unknown): RecallFinding | null {
  const record = asRecord(value);
  if (!record) return null;
  const source = text(record.source);
  const id = text(record.id);
  const quote = typeof record.quote === "string" ? record.quote : undefined;
  if (!source || !id || quote === undefined || !quote.trim()) return null;
  const provenance = asRecord(record.provenance) ?? {};
  const startChar = count(record.start_char);
  return {
    source,
    id,
    quote,
    sourceBot: text(provenance.source_bot),
    sessionId: text(provenance.session_id),
    at: text(provenance.at),
    follows: text(provenance.follows),
    reviewRef: text(provenance.review_ref),
    startChar,
    citation: recallCitation(source, id, startChar),
  };
}

function parseCoverage(value: unknown): RecallCoverage[] {
  const record = asRecord(value);
  if (!record) return [];
  const entries: RecallCoverage[] = [];
  for (const [source, raw] of Object.entries(record)) {
    const item = asRecord(raw);
    if (!item) continue;
    entries.push({
      source,
      status: text(item.status) ?? "unknown",
      records: count(item.records),
      headFallbacks: count(item.head_fallbacks),
      withheld: count(item.withheld),
      errorCode: text(item.error_code),
    });
  }
  return entries;
}

/** Decode a stored or live `context_recall` result. Null = not a recall
 * packet (malformed, legacy text, or a preview truncated mid-JSON). */
export function parseRecallResult(raw: unknown): RecallPacket | null {
  const value = unwrapRecallPacket(raw);
  if (!value) return null;
  const rawStatus = String(value.status);
  const findingsRaw = value.findings as unknown[];
  const findings = findingsRaw.map(parseFinding).filter((item): item is RecallFinding => item !== null);
  const metrics = asRecord(value.metrics);
  return {
    status: KNOWN_STATUSES.has(rawStatus) ? (rawStatus as RecallStatus) : "unknown",
    rawStatus,
    errorCode: text(value.error_code),
    findings,
    malformedFindings: findingsRaw.length - findings.length,
    coverage: parseCoverage(value.coverage),
    missing: strings(value.missing),
    uncertainty: text(value.uncertainty),
    scope: text(value.scope),
    truncated: value.truncated === true,
    rejectedFindings: count(value.rejected_findings) ?? 0,
    handle: text(value.handle),
    elapsedMs: count(metrics?.elapsed_ms),
    value,
  };
}

/** Readable request: accepts the tool's `{request: {...}}` envelope or a flat
 * argument object. Null when no recognisable request is present. */
export function parseRecallRequest(args: unknown): RecallRequest | null {
  const outer = asRecord(typeof args === "string" ? parseJsonText(args) : args);
  if (!outer) return null;
  const request = asRecord(outer.request) ?? outer;
  const query = text(request.query);
  const sources = strings(request.sources);
  const taskIds = strings(request.task_ids);
  const handle = text(request.handle);
  if (!query && !handle && sources.length === 0 && taskIds.length === 0) return null;
  return { query, sources, taskIds, handle, outputTokens: count(request.output_tokens) };
}

/** Lowercase, space-separated wording for machine codes (`source_unavailable`). */
export function humanizeCode(code: string): string {
  return code.replace(/_/g, " ").trim();
}

export interface RecallStatusSummary {
  tone: "success" | "warning" | "neutral" | "danger";
  label: string;
  detail: string;
}

/** Honest headline: only `ok` with displayable findings reads as success. */
export function recallStatusSummary(packet: RecallPacket): RecallStatusSummary {
  const n = packet.findings.length;
  switch (packet.status) {
    case "ok":
      return n > 0
        ? { tone: "success", label: `${n} ${n === 1 ? "finding" : "findings"}`, detail: "Quoted from stored history. Check the date before treating it as current." }
        : { tone: "warning", label: "No displayable findings", detail: "The tool reported ok, but returned nothing that can be shown. Check the raw response." };
    case "partly_answered":
      return {
        tone: "warning",
        label: n > 0 ? `Partly answered: ${n} ${n === 1 ? "finding" : "findings"}` : "Partly answered",
        detail: "The findings answer only part of the question. The rest was not found, which is not proof that it never happened.",
      };
    case "partial":
      return {
        tone: "warning",
        label: packet.errorCode === "timeout" ? "Recall partial: synthesis timed out" : "Recall partial",
        detail: "Degraded result: retrieval-ranked quotes, not model-selected answers. Later corrections may be missing.",
      };
    case "insufficient_evidence":
      return { tone: "warning", label: "No answer found", detail: "Recall could not support an answer. This is not proof that nothing happened." };
    case "no_match":
      return { tone: "neutral", label: "No match", detail: "Every searched source completed without a matching record." };
    case "error":
      return {
        tone: "danger",
        label: "Recall failed",
        detail: packet.errorCode ? `Error: ${humanizeCode(packet.errorCode)}.` : "The tool returned an error without a code.",
      };
    default:
      return { tone: "warning", label: `Unrecognized status: ${packet.rawStatus}`, detail: "Check the raw response." };
  }
}

/** Collapsed-header line: outcome first, then the question. Null while the
 * result is unreadable (pending or a preview cut mid-JSON) so the header
 * keeps showing the question alone. */
export function recallHeaderSummary(call: { arguments?: unknown; result?: unknown; status?: string; error?: boolean }): string | null {
  if (call.status !== "completed" || call.error === true) return null;
  const packet = parseRecallResult(call.result);
  if (!packet) return null;
  const query = parseRecallRequest(call.arguments)?.query?.replace(/\s+/g, " ");
  const label = recallStatusSummary(packet).label;
  return query ? `${label} · ${query}` : label;
}

/** The outcome alone, for a card too narrow for the count and the question
 * ("Partly answered", not "Partly answered: 2 findings · …"). */
export function recallNarrowOutcome(call: Parameters<typeof recallHeaderSummary>[0]): string | null {
  if (call.status !== "completed" || call.error === true) return null;
  const packet = parseRecallResult(call.result);
  return packet && recallStatusSummary(packet).label.split(":")[0];
}

const SOURCE_LABELS: Record<string, string> = {
  messages: "Message",
  memories: "Memory",
  tasks: "Task",
  tool_evidence: "Tool evidence",
  tool_args: "Attempted command",
};

export function recallSourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? humanizeCode(source);
}

export type CoverageTone = "success" | "neutral" | "warning" | "danger";

export function coverageTone(status: string): CoverageTone {
  if (status === "ok") return "success";
  if (status === "no_match") return "neutral";
  if (status === "partial" || status === "searching" || status === "unknown") return "warning";
  return "danger";
}
