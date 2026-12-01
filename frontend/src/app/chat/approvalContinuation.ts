// Approval continuation detection (TASK-305, extended for TASK-639).
//
// These messages are internal plumbing, not authored chat: the backend sends
// the approval outcome as a `user` message to resume the agent's turn, so the
// DB row is literally attributed to the human. Rendering it as a full user
// bubble makes it look like the user typed a wall of JSON at themselves.
//
// Two protocol shapes arrive here:
//
//  * harness/Bash approvals (TASK-305) — a stable trailing marker and JSON
//    metadata, falling back to the historical English prefix for stored rows;
//  * MCP approvals (TASK-639) — the tool has ALREADY been executed server-side
//    and the real normalized result is carried back in a machine-readable
//    envelope. The sentinel prefix is a deliberate protocol constant
//    (`MCP_RESULT_ENVELOPE_PREFIX` in llm-bawt's approval_continuations.py),
//    not a heuristic, so matching on it is stable.
//
// Pure parsing only — no JSX — so it can be unit tested without a renderer.

export type ApprovalContinuationKind =
  | "approved"
  | "denied"
  | "responded"
  | "reviewed"
  | "executed"
  | "failed";

export interface ParsedApprovalContinuation {
  kind: ApprovalContinuationKind;
  toolName: string;
  /** Short human summary of the actual outcome. MCP results only. */
  detail?: string;
  /** The executed tool's normalized result, for the expanded view (TASK-1631). */
  result?: Record<string, unknown>;
  /** Approval card id; also the dedupe key for one continuation. */
  approvalRequestId?: string;
}

/** Must stay in sync with llm-bawt `HARNESS_CONTINUATION_MARKER`. */
export const HARNESS_CONTINUATION_MARKER = "[LLM_BAWT_HARNESS_CONTINUATION_V1]";

const APPROVAL_PATTERNS: { re: RegExp; kind: ApprovalContinuationKind }[] = [
  { re: /^\[The user APPROVED the (\S+) action/, kind: "approved" },
  { re: /^\[The user DENIED the (\S+) action/, kind: "denied" },
  { re: /^\[The user did NOT run the (\S+) action/, kind: "responded" },
  { re: /^\[The user reviewed the (\S+) action/, kind: "reviewed" },
];

/** Must stay in sync with llm-bawt `MCP_RESULT_ENVELOPE_PREFIX`. */
export const MCP_RESULT_ENVELOPE_PREFIX = "[LLM_BAWT_MCP_TOOL_RESULT]";

interface McpEnvelope {
  approval_request_id?: unknown;
  tool_name?: unknown;
  is_error?: unknown;
  result?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function truncate(value: string, max = 120): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/**
 * Summarize the executed call for the chip.
 *
 * `ops_run` gets the operation slug + job state, which is the part a human
 * actually wants to see ("did the restart happen?"). Everything else falls
 * back to whatever status/message/error the result carries. Returns "" rather
 * than inventing a summary when the payload is an unrecognized shape.
 */
function describeResult(result: Record<string, unknown> | null): string {
  if (!result) return "";
  const operation = asText(result.operation);
  const state = asText(result.state);
  if (operation) return state ? `${operation} → ${state}` : operation;
  const error = asText(result.error);
  if (error) return truncate(error);
  const message = asText(result.message);
  if (message) return truncate(message);
  return asText(result.status);
}

function parseMcpEnvelope(trimmed: string): ParsedApprovalContinuation | null {
  if (!trimmed.startsWith(MCP_RESULT_ENVELOPE_PREFIX)) return null;
  const body = trimmed.slice(MCP_RESULT_ENVELOPE_PREFIX.length).trimStart();
  // The envelope is `PREFIX\n<json>\n<instruction sentence>`; the JSON is one
  // canonical line, so take up to the first newline.
  const jsonLine = body.split("\n", 1)[0] ?? "";

  let envelope: McpEnvelope;
  try {
    envelope = (JSON.parse(jsonLine) as McpEnvelope) ?? {};
  } catch {
    // A malformed envelope is still plumbing — never fall through to a user
    // bubble and dump raw protocol text into the conversation.
    return { kind: "failed", toolName: "MCP tool", detail: "unreadable result" };
  }

  const toolName = asText(envelope.tool_name) || "MCP tool";
  const result = asRecord(envelope.result);
  const status = asText(result?.status).toLowerCase();
  const base = {
    toolName,
    detail: describeResult(result),
    ...(result ? { result } : {}),
    ...(asText(envelope.approval_request_id) ? { approvalRequestId: asText(envelope.approval_request_id) } : {}),
  };

  if (status === "denied") return { kind: "denied", ...base };
  if (status === "responded") return { kind: "responded", ...base };
  if (status === "cancelled") return { kind: "reviewed", ...base };

  const isError = envelope.is_error === true || status === "failed";
  return { kind: isError ? "failed" : "executed", ...base };
}

function parseHarnessMetadata(content: string): ParsedApprovalContinuation | null {
  const marker = `\n${HARNESS_CONTINUATION_MARKER}\n`;
  const index = content.lastIndexOf(marker);
  if (index < 0) return null;
  // A logged frame quoted inside a larger user message is not a continuation.
  // New writers place any /new guidance before this final metadata line.
  const line = content.slice(index + marker.length);
  if (line.includes("\n")) return null;
  try {
    const metadata = asRecord(JSON.parse(line));
    const kind = metadata?.kind;
    const toolName = asText(metadata?.tool_name);
    if (!toolName || !["approved", "denied", "responded", "reviewed"].includes(kind as string)) return null;
    return { kind: kind as ApprovalContinuationKind, toolName };
  } catch {
    return null;
  }
}

export function parseApprovalContinuation(
  content: string | undefined,
): ParsedApprovalContinuation | null {
  if (!content) return null;
  const trimmed = content.trimStart();
  const mcp = parseMcpEnvelope(trimmed);
  if (mcp) return mcp;
  const harness = parseHarnessMetadata(trimmed);
  if (harness) return harness;
  for (const { re, kind } of APPROVAL_PATTERNS) {
    const m = trimmed.match(re);
    if (m) return { kind, toolName: m[1] };
  }
  return null;
}
