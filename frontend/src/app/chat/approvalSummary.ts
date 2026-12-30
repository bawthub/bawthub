/**
 * Approval facts — turns a gated tool call's raw arguments into the few key
 * data points a human needs to decide, each classified so the card can make
 * anything referenceable (tasks, operations, URLs, hashes, long values) open a
 * popup instead of being truncated away.
 *
 * Pure: no React, no store. ApprovalCard/ApprovalFacts render the result.
 */

export type FactKind = "task" | "operation" | "url" | "hash" | "json" | "text";

export interface ApprovalFact {
  /** Stable key (argument path). */
  key: string;
  /** Human label ("workflow run id"). */
  label: string;
  /** Full value as a string — always the popup's payload. */
  value: string;
  /** Short inline display (hashes/long text are elided). */
  display: string;
  kind: FactKind;
  /** True when the inline display hides part of the value. */
  elided: boolean;
}

/** Everything except short plain text opens a popup. */
export function factOpensPopup(fact: ApprovalFact): boolean {
  return fact.kind !== "text" || fact.elided;
}

export interface ApprovalSummary {
  /** Headline: what is being acted on (operation slug, label, file…). */
  title: string;
  /** Kind of the headline, so an operation title can open its catalog entry. */
  titleKind: "operation" | "text";
  /** One-line human intent when the caller supplied one (Bash `description`). */
  intent: string;
  facts: ApprovalFact[];
}

const TASK_RE = /^TASK-\d+$/i;
const TASK_INLINE_RE = /\bTASK-\d+\b/gi;
const URL_RE = /^https?:\/\/\S+$/i;
const HASH_RE = /^(?:sha\d+:)?[0-9a-f]{16,}$/i;
const MAX_INLINE = 44;

/** Arguments that are the headline/intent or pure transport noise, not facts. */
const HIDDEN_KEYS = new Set(["command", "description", "operation", "args", "idempotency_key"]);

/** Bare tool name, stripping an MCP `mcp__server__` prefix. */
export function baseToolName(toolName: string): string {
  return toolName.split("__").pop() || toolName;
}

function humanLabel(key: string): string {
  return key.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Shorten a hash to its recognizable head: `sha256:609ac803…`. */
function shortHash(value: string): string {
  const [algo, hex] = value.includes(":") ? value.split(":", 2) : ["", value];
  return `${algo ? `${algo}:` : ""}${hex.slice(0, 10)}…`;
}

export function classifyValue(key: string, raw: unknown): ApprovalFact | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const label = humanLabel(key);
  if (typeof raw === "object") {
    const compact = JSON.stringify(raw);
    if (compact === "{}" || compact === "[]") return null;
    const elided = compact.length > MAX_INLINE;
    return {
      key, label, kind: "json", elided,
      value: JSON.stringify(raw, null, 2),
      display: elided ? `${compact.slice(0, MAX_INLINE - 1)}…` : compact,
    };
  }
  const value = String(raw);
  if (TASK_RE.test(value)) {
    return { key, label, value: value.toUpperCase(), display: value.toUpperCase(), kind: "task", elided: false };
  }
  if (URL_RE.test(value)) {
    let display = value;
    try {
      const url = new URL(value);
      display = `${url.host}${url.pathname === "/" ? "" : url.pathname}`;
    } catch { /* keep raw */ }
    const elided = display.length > MAX_INLINE;
    return { key, label, value, kind: "url", elided, display: elided ? `${display.slice(0, MAX_INLINE - 1)}…` : display };
  }
  if (HASH_RE.test(value)) {
    return { key, label, value, display: shortHash(value), kind: "hash", elided: true };
  }
  const elided = value.length > MAX_INLINE || value.includes("\n");
  const firstLine = value.split("\n", 1)[0];
  return {
    key, label, value, kind: "text", elided,
    display: elided ? `${firstLine.slice(0, MAX_INLINE - 1)}…` : value,
  };
}

/**
 * Where an approval's bot chip leads: the bot's chat, landed on the user
 * message that started the gated turn when known (`?message=` deep link).
 */
export function approvalConversationHref(botId: string, triggerMessageId?: string | null): string {
  const base = `/chat/${encodeURIComponent(botId)}`;
  return triggerMessageId ? `${base}?message=${encodeURIComponent(triggerMessageId)}` : base;
}

/** Split text into plain runs and TASK-N references (for inline task links). */
export function splitTaskRefs(text: string): Array<{ text: string; task: boolean }> {
  const parts: Array<{ text: string; task: boolean }> = [];
  let last = 0;
  for (const match of text.matchAll(TASK_INLINE_RE)) {
    const at = match.index ?? 0;
    if (at > last) parts.push({ text: text.slice(last, at), task: false });
    parts.push({ text: match[0].toUpperCase(), task: true });
    last = at + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), task: false });
  return parts;
}

/**
 * One line of an approval prompt, classified for display (TASK-1474).
 *
 * A one-line prompt is a policy reason and renders as plain text. A multi-line
 * prompt is a structured card body: a line led by an ALL-CAPS label
 * ("FIRST RUN: …", "NEWLY TRUSTED since …") is something the approver must not
 * miss, and a "Label: value" line keeps its full value (mount and env-name
 * lists) intact and visually distinct from its label.
 */
export type PromptLine =
  | { kind: "alert"; text: string }
  | { kind: "field"; label: string; value: string }
  | { kind: "text"; text: string };

const ALERT_LEAD_RE = /^[A-Z]{3,}(?:[ _-][A-Z]{2,})*(?=[:\s]|$)/;
const FIELD_RE = /^([^:]{1,60}?):\s+(\S.*)$/;

export function parseApprovalPrompt(prompt: string): PromptLine[] {
  const lines = prompt.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return lines.map((text) => ({ kind: "text", text }));
  return lines.map((text): PromptLine => {
    if (ALERT_LEAD_RE.test(text)) return { kind: "alert", text };
    const field = FIELD_RE.exec(text);
    return field ? { kind: "field", label: field[1], value: field[2] } : { kind: "text", text };
  });
}

export function summarizeApproval(input: {
  toolName: string;
  arguments: unknown;
  label: string;
  subject: string;
}): ApprovalSummary {
  const tool = baseToolName(input.toolName);
  const args = asRecord(input.arguments) ?? {};
  const facts: ApprovalFact[] = [];
  const push = (key: string, value: unknown) => {
    const fact = classifyValue(key, value);
    if (fact) facts.push(fact);
  };

  if (tool === "ops_run" && typeof args.operation === "string") {
    // Operation args are decision-relevant; transport metadata stays in the
    // collapsed raw request rather than taking space in the approval summary.
    for (const [key, value] of Object.entries(asRecord(args.args) ?? {})) push(key, value);
    for (const [key, value] of Object.entries(args)) {
      if (!HIDDEN_KEYS.has(key)) push(key, value);
    }
    return { title: args.operation, titleKind: "operation", intent: "", facts };
  }

  // Its question names the provider, the key and both endings; the arguments only repeat it.
  if (tool !== "provider_key") {
    for (const [key, value] of Object.entries(args)) {
      if (!HIDDEN_KEYS.has(key)) push(key, value);
    }
  }
  const intent = typeof args.description === "string" ? args.description : "";
  const command = typeof args.command === "string" ? args.command : "";
  const title = input.label || intent || command.split("\n", 1)[0] || input.subject || tool;
  return { title, titleKind: "text", intent: title === intent ? "" : intent, facts };
}
