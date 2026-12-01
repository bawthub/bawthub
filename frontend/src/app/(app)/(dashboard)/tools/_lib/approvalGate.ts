/**
 * Provisional client-side approximation only, NEVER enforcement authority.
 * Python regex/glob/Unicode semantics differ from JavaScript. Authoritative
 * previews use POST /tool-approval-policies/preview; do not validate saves here.
 *
 * TEST-ONLY (TASK-2228): no production module may import this file; app code
 * takes the shapes from ./gatePolicy. approvalGate.test.ts enforces the fence.
 * Known divergence: globToRegExp does not match Python fnmatch for `[!x]`
 * classes or newlines, so never use it to predict a live verdict.
 * Historical approximate correspondence to `src/agent_bridge/approval.py`:
 *   - `_tool_tail`                       → toolTail
 *   - `ApprovalPolicy.applies_to`        → appliesTo
 *   - `derive_subject` / `_derive_ops_run_subject` → deriveSubject
 *   - `ApprovalPolicy.matches_subject`   → matchesSubject
 *   - `evaluate` (+ `_FAIL_CLOSED_TOOLS`) → evaluateGate
 *
 * The two fall-throughs are NOT the same and the UI must not blur them:
 *   - a fail-closed tool (`ops_run`) with no matching policy is REQUIRED to ask
 *     (high severity) — a deleted policy row cannot silently ungate a
 *     privileged catalogued script;
 *   - any other tool with no matching policy is genuinely ALLOWED, with nobody
 *     having chosen that. Modelled as an explicit `ungated` verdict so the page
 *     can shout about it rather than rendering an absence.
 */

import type { GatePolicy, ToolInput } from "./gatePolicy";

export type { GatePolicy, ToolInput };

/** Mirrors `_FAIL_CLOSED_TOOLS`. Read-only ops tools are deliberately absent. */
export const FAIL_CLOSED_TOOLS: ReadonlySet<string> = new Set(["ops_run"]);

/** Mirrors `_DEFAULT_FIELD_BY_TOOL`. */
export const DEFAULT_FIELD_BY_TOOL: Readonly<Record<string, string>> = {
  Bash: "command",
  BashOutput: "command",
  Shell: "command",
};

export type GateSource = "policy" | "fail_closed" | "default_allow";

export type GateVerdict = {
  /** "require_approval" | "allow" | "deny" | "ungated" */
  action: string;
  severity: string | null;
  /** The policy that decided it, or null on a fall-through. */
  policy: GatePolicy | null;
  /** The exact subject the winning match was tested against. */
  subject: string;
  /** How the verdict was reached — a policy, or which fall-through. */
  source: GateSource;
};

/** Strip MCP namespacing so `mcp__bawthub__ops_run` targets an `ops_run` policy. */
export function toolTail(toolName: string): string {
  if (!toolName) return "";
  const parts = toolName.split("__");
  return parts[parts.length - 1] || "";
}

/** Port of `ApprovalPolicy.applies_to` — backend + tool, matcher not consulted. */
export function appliesTo(policy: GatePolicy, backend: string, toolName: string): boolean {
  if (!policy.enabled) return false;
  const scope = (policy.backend_scope || "*").trim();
  if (scope !== "*" && scope !== "" && scope.toLowerCase() !== (backend || "").trim().toLowerCase()) {
    return false;
  }
  const want = (policy.tool_name || "*").trim();
  if (want === "*" || want === "") return true;
  return toolTail(toolName) === toolTail(want);
}

/**
 * Deterministic JSON with sorted keys.
 *
 * Python's `json.dumps` defaults to `", "` / `": "` separators; the ops subject
 * asks for compact ones. Both shapes are load-bearing — a policy pattern is
 * matched against these exact bytes — so the spacing is a parameter, not a
 * detail.
 */
function stableJson(value: unknown, compact: boolean): string {
  const itemSep = compact ? "," : ", ";
  const keySep = compact ? ":" : ": ";
  const walk = (v: unknown): string => {
    if (v === null || v === undefined) return "null";
    if (typeof v === "string") return JSON.stringify(v);
    if (typeof v === "number") return Number.isFinite(v) ? JSON.stringify(v) : "null";
    if (typeof v === "boolean") return v ? "true" : "false";
    if (Array.isArray(v)) return `[${v.map(walk).join(itemSep)}]`;
    if (typeof v === "object") {
      const obj = v as Record<string, unknown>;
      const body = Object.keys(obj)
        .sort()
        .map((k) => `${JSON.stringify(k)}${keySep}${walk(obj[k])}`)
        .join(itemSep);
      return `{${body}}`;
    }
    return JSON.stringify(String(v));
  };
  return walk(value);
}

/**
 * Canonical ops_run subject: `operation=<slug> args=<compact sorted JSON>`.
 * Mirrors `_derive_ops_run_subject`. The idempotency key is transport metadata
 * and deliberately absent — it must not shift the subject or the grant key.
 */
export function opsRunSubject(slug: string, args: Record<string, unknown> = {}): string {
  return `operation=${(slug || "").trim()} args=${stableJson(args ?? {}, true)}`;
}

/** Port of `derive_subject` — the string a matcher is tested against. */
export function deriveSubject(toolName: string, input: ToolInput, fieldName?: string | null): string {
  let fld = (fieldName || "").trim();
  const tail = toolTail(toolName);
  const isDict = typeof input === "object" && input !== null && !Array.isArray(input);
  if (!fld && tail === "ops_run") {
    if (!isDict) return "operation= args={}";
    const dict = input as Record<string, unknown>;
    const op = typeof dict.operation === "string" ? dict.operation : "";
    const rawArgs = dict.args;
    const args =
      typeof rawArgs === "object" && rawArgs !== null && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {};
    return opsRunSubject(op, args);
  }
  if (!fld) fld = DEFAULT_FIELD_BY_TOOL[tail] ?? "*";

  if (fld !== "*" && isDict) {
    const val = (input as Record<string, unknown>)[fld];
    if (typeof val === "string") return val;
    if (val === null || val === undefined) return "";
    return stableJson(val, false);
  }
  if (typeof input === "string") return input;
  return stableJson(input ?? null, false);
}

/** Mirrors `_SHELL_TOOLS`. */
const SHELL_TOOLS = new Set(Object.keys(DEFAULT_FIELD_BY_TOOL));

/** Mirrors `_HEREDOC_DATA_SINKS` — commands that store a heredoc, never run it. */
const HEREDOC_DATA_SINKS = new Set(["cat", "tee"]);

/** Mirrors `_COMMAND_PREFIXES`. */
const COMMAND_PREFIXES = new Set(["sudo", "command", "nohup", "exec", "time", "env"]);

const HEREDOC_START_RE = /<<-?[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g;

/** Port of `_heredoc_body_is_inert`. */
function heredocBodyIsInert(line: string, opIndex: number): boolean {
  const segment = line.slice(0, opIndex).split(/\|\||&&|[|;&]/).pop() ?? "";
  for (const token of segment.split(/\s+/).filter(Boolean)) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) continue;
    if ("-<>".includes(token[0]) || /^\d+[<>]/.test(token)) continue;
    if (COMMAND_PREFIXES.has(token)) continue;
    const base = (token.split("/").pop() ?? "").replace(/^["']|["']$/g, "");
    return HEREDOC_DATA_SINKS.has(base);
  }
  return false;
}

/** Port of `strip_inert_heredoc_bodies` (TASK-860). */
export function stripInertHeredocBodies(command: string): string {
  if (!command.includes("<<")) return command;
  const lines = command.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    out.push(line);
    i += 1;
    HEREDOC_START_RE.lastIndex = 0;
    const opened: Array<{ tag: string; inert: boolean }> = [];
    for (const m of line.matchAll(HEREDOC_START_RE)) {
      opened.push({ tag: m[2], inert: heredocBodyIsInert(line, m.index ?? 0) });
    }
    for (const { tag, inert } of opened) {
      const body: string[] = [];
      while (i < lines.length && lines[i].trim() !== tag) {
        body.push(lines[i]);
        i += 1;
      }
      const terminated = i < lines.length;
      if (!inert || !terminated) out.push(...body);
      if (terminated) {
        out.push(lines[i]);
        i += 1;
      }
    }
  }
  return out.join("\n");
}

/**
 * Port of `matchable_subject`: what a pattern is tested against. Only shell
 * subjects differ from the raw subject — inert heredoc bodies are file
 * *contents*, not commands, so they must not be judged as commands.
 */
export function matchableSubject(toolName: string, subject: string): string {
  if (!subject || !SHELL_TOOLS.has(toolTail(toolName))) return subject;
  return stripInertHeredocBodies(subject);
}

/** Port of `ApprovalPolicy.matches_subject`. */
export function matchesSubject(policy: GatePolicy, subject: string): boolean {
  const pat = policy.pattern || "";
  switch ((policy.matcher_type || "").toLowerCase()) {
    case "always":
      return true;
    case "exact":
      return subject.trim() === pat.trim();
    case "prefix":
      return subject.replace(/^\s+/, "").startsWith(pat);
    case "contains":
      return subject.includes(pat);
    case "glob":
      return globToRegExp(pat)?.test(subject) ?? false;
    case "regex":
      try {
        // Python uses re.search — unanchored. `RegExp.test` is the same.
        return new RegExp(pat).test(subject);
      } catch {
        // A malformed pattern must never match — same backstop as the server,
        // which cannot let a bad regex throw on the hot path OR silently gate.
        return false;
      }
    default:
      // `MatcherType.coerce` degrades unknown values to EXACT, not to a
      // no-match. Mirror that or the preview would under-report gating.
      return subject.trim() === pat.trim();
  }
}

/** fnmatch-style glob → RegExp. Supports *, ?, and [chars]. */
function globToRegExp(pattern: string): RegExp | null {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*") out += ".*";
    else if (c === "?") out += ".";
    else if (c === "[") {
      const close = pattern.indexOf("]", i + 1);
      if (close === -1) {
        out += "\\[";
      } else {
        out += `[${pattern.slice(i + 1, close)}]`;
        i = close;
      }
    } else out += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  try {
    return new RegExp(`^${out}$`);
  } catch {
    return null;
  }
}

/** Port of `evaluate`: first applicable match wins, ordered by (order, id). */
export function evaluateGate(
  policies: GatePolicy[],
  backend: string,
  toolName: string,
  input: ToolInput,
): GateVerdict {
  const ordered = [...policies].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  for (const p of ordered) {
    if (!appliesTo(p, backend, toolName)) continue;
    const subject = deriveSubject(toolName, input, p.field);
    if (!matchesSubject(p, matchableSubject(toolName, subject))) continue;
    return { action: p.action, severity: p.severity, policy: p, subject, source: "policy" };
  }
  const subject = deriveSubject(toolName, input, null);
  if (FAIL_CLOSED_TOOLS.has(toolTail(toolName))) {
    return {
      action: "require_approval",
      severity: "high",
      policy: null,
      subject,
      source: "fail_closed",
    };
  }
  return { action: "ungated", severity: null, policy: null, subject, source: "default_allow" };
}

/** Convenience wrapper: gate verdict for a catalogued operation. */
export function resolveGate(
  policies: GatePolicy[],
  slug: string,
  args: Record<string, unknown> = {},
  backend = "claude-code",
): GateVerdict {
  return evaluateGate(policies, backend, "ops_run", { operation: slug, args });
}

/** Convenience wrapper: gate verdict for a shell command string. */
export function resolveShellGate(
  policies: GatePolicy[],
  command: string,
  backend = "*",
  toolName = "Bash",
): GateVerdict {
  return evaluateGate(policies, backend, toolName, { command });
}

/** Does this policy participate in ops_run decisions at all? */
export function isOpsRunPolicy(p: GatePolicy): boolean {
  return appliesTo(p, "*", "ops_run");
}

/**
 * Every ops_run policy that mentions this slug anywhere in its pattern, even if
 * it isn't the one that wins. Surfaces args-specific rules that `resolveGate`
 * (evaluated with empty args) would not reach, so the UI can say "there are
 * narrower rules here" instead of implying one flat answer.
 */
export function relatedPolicies(policies: GatePolicy[], slug: string): GatePolicy[] {
  return policies.filter((p) => isOpsRunPolicy(p) && !!p.pattern && p.pattern.includes(slug));
}

/**
 * Reverse lookup: which catalog slugs does this policy currently govern? An
 * ops_run policy whose pattern names a slug that no longer exists is dead
 * weight, and the UI should be able to say so.
 */
export function governedSlugs(policy: GatePolicy, slugs: string[]): string[] {
  if (!isOpsRunPolicy(policy)) return [];
  if ((policy.matcher_type || "").toLowerCase() === "always") return [...slugs];
  return slugs.filter((s) =>
    matchesSubject(policy, deriveSubject("ops_run", { operation: s, args: {} }, policy.field)),
  );
}

/** The ordered rules that would even be consulted for a tool, for UI listing. */
export function applicablePolicies(
  policies: GatePolicy[],
  backend: string,
  toolName: string,
): GatePolicy[] {
  return [...policies]
    .filter((p) => appliesTo(p, backend, toolName))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}
