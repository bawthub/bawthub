// Tool metadata + non-component exports extracted from ClaudeToolCallCard.tsx.
//
// WHY THIS FILE EXISTS: React Fast Refresh only hot-swaps a module whose exports
// are ALL React components. ClaudeToolCallCard.tsx used to also export these
// non-component symbols (a Context + three helper functions), which made the
// whole (very central) module ineligible — every edit in its refresh boundary
// (MessageList, AssistantTurn, AgentActivityRow, the card itself) fell back to a
// FULL PAGE RELOAD (the dev "flash"). Keeping the tool-metadata helpers here —
// where they arguably belong anyway — lets the card export only components.
//
// `asRecord` / `str` are shared by these helpers and the card's body renderers.

import React from "react";
import { type ToolActivityCall } from "./activity/agentActivity";
import { isMcpStyleToolName, normalizeToolName, summarizeScalarArgs, toolNamespaceDescriptor } from "./toolPresentation";
import { isRecallToolName, parseRecallRequest } from "./recallResult";
import { toolResultSummary } from "./toolResults/summaries";

/* ─── Generic arg helpers (shared with ClaudeToolCallCard body renderers) ── */

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
  return null;
}

export function str(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

/** Extract the remote command from an SSH invocation, or null if not SSH. */
export function extractSshRemoteCommand(command: string): string | null {
  const stripped = command.replace(/^\s*(?:#[^\n]*\n\s*)+/, "");
  if (!/^\s*ssh\b/.test(stripped)) return null;

  const doubleQuoted = stripped.match(/^ssh\s+(?:-\S+(?:\s+\S+)?\s+)*\S+\s+"([^"]+)"/);
  if (doubleQuoted) return doubleQuoted[1];

  const singleQuoted = stripped.match(/^ssh\s+(?:-\S+(?:\s+\S+)?\s+)*\S+\s+'([^']+)'/);
  if (singleQuoted) return singleQuoted[1];

  if (/\|\s*ssh\b/.test(command)) return null;

  const unquoted = stripped.match(/^ssh\s+(?:-\S+(?:\s+\S+)?\s+)*\S+\s+([\s\S]+)/);
  if (unquoted) {
    const remote = unquoted[1].replace(/\s*2>&1.*$/, "").trim();
    return remote || null;
  }

  return null;
}

/** The display command from shell-tool args: Claude/Codex `shell` pass
 *  `command`, Codex `exec_command` passes `cmd` (TASK-1984). Display/copy only;
 *  Request and Raw keep the supplied arguments. */
export function shellCommandText(args: Record<string, unknown> | null | undefined): string {
  return canonicalizeShellCommand(args?.command ?? args?.cmd);
}

/** Unwrap login-shell commands for display; bare commands stay unchanged. */
export function canonicalizeShellCommand(command: unknown): string {
  // Array form: the script is the arg right after a -c-family flag
  // (`-c`, `-lc`, `-lic`) that follows a shell binary. Otherwise space-join.
  if (Array.isArray(command)) {
    const parts = command.map((c) => str(c));
    const ci = parts.findIndex((p) => /^-[a-z]*c$/i.test(p));
    if (ci > 0 && /(?:^|\/)(?:ba|z|da|k)?sh$/i.test(parts[ci - 1] ?? "") && parts[ci + 1] != null) {
      return parts.slice(ci + 1).join(" ").trim();
    }
    return parts.join(" ").trim();
  }

  const cmd = str(command).trim();
  // String form: `/bin/bash -lc "…"` / `sh -c '…'`. Anchor on an optional path
  // + shell binary + a -c-family flag, then unwrap the quoted (or trailing)
  // script. Only matches a genuine wrapper, so bare commands fall through.
  const m = cmd.match(/^(?:\S*\/)?(?:ba|z|da|k)?sh\s+-[a-z]*c\s+([\s\S]+)$/i);
  if (m) {
    const rest = m[1].trim();
    const dq = rest.match(/^"([\s\S]*)"$/);
    if (dq) return dq[1];
    const sq = rest.match(/^'([\s\S]*)'$/);
    if (sq) return sq[1];
    return rest;
  }
  return cmd;
}

/** Short human-readable descriptor for a tool call, rendered inline in the
 *  card header. Tools that ship a `description` arg (Bash, Task — Claude's
 *  tool schema requires them to write a 5-10 word summary) surface it here;
 *  everything else returns empty so the header row stays clean. */
export function toolDescriptor(call: ToolActivityCall): string {
  const args = asRecord(call.arguments);
  const namespace = toolNamespaceDescriptor(call.name);
  const desc = args && typeof args.description === "string" ? args.description.trim() : "";

  // MCP tools rarely provide a polished human description; the important UX is
  // showing which server handled the call and a compact scalar-arg summary.
  // Codex records MCP names bare, so there is no server: the args carry it.
  if (isMcpStyleToolName(call.name)) {
    return namespace || summarizeScalarArgs(call.arguments, 2);
  }

  // Whitelisted tools where `args.description` is meant as a human label.
  switch (normalizeToolName(call.name)) {
    // Tools whose `description` arg is a concise human summary.
    case "Bash":            // also codex `shell`
    case "Task":
    case "Agent":
    case "Monitor":
      return desc || namespace;

    // TaskCreate uses `subject` (the task title), not `description`.
    case "TaskCreate":
      return (args && typeof args.subject === "string" ? args.subject.trim() : "") || namespace;

    // TaskUpdate: show what changed (e.g. "→ completed" or new subject).
    case "TaskUpdate": {
      const status = args && typeof args.status === "string" ? args.status.trim() : "";
      const subject = args && typeof args.subject === "string" ? args.subject.trim() : "";
      if (status) return `→ ${status}`;
      if (subject) return subject;
      return namespace;
    }

    // PushNotification: the message IS the one-liner.
    case "PushNotification": {
      const msg = args && typeof args.message === "string" ? args.message.trim() : "";
      return msg ? (msg.length > 60 ? msg.slice(0, 57) + "…" : msg) : namespace;
    }

    default:
      return namespace;
  }
}

/** Compact technical detail for a tool call — the command being run, file
 *  being touched, pattern being searched, etc. Rendered in the header's
 *  spare space when the body is hidden (minimal / single-line view) so a
 *  collapsed row still tells you *what* the call did, not just which tool.
 *  Path details (registry `pathDetail`) render through PathDetail. */
export function toolDetail(call: ToolActivityCall): string {
  const args = asRecord(call.arguments);
  const name = normalizeToolName(call.name);
  if (isMcpStyleToolName(call.name)) {
    // A readable result renderer may summarize the outcome in one line.
    const summary = toolResultSummary(call);
    if (summary) return summary;
    // context_recall nests its arguments under `request`; show the question.
    if (isRecallToolName(call.name)) return parseRecallRequest(call.arguments)?.query?.replace(/\s+/g, " ") ?? "";
    return summarizeScalarArgs(call.arguments, 3);
  }
  if (name === "ToolSearch") {
    // TASK-1926: name the loaded tools instead of the opaque select: query.
    const summary = toolResultSummary(call);
    if (summary) return summary;
  }
  if (!args) return "";
  switch (name) {
    case "Bash": {         // also codex `shell`
      // Canonicalize first: strips codex's `/bin/bash -lc "…"` wrapper (string
      // or array form) so shell and Bash render identically. Then unwrap SSH.
      const cmd = shellCommandText(args);
      const remote = extractSshRemoteCommand(cmd);
      return (remote ?? cmd).replace(/\s+/g, " ");
    }
    case "Read":
    case "View":
    case "NotebookRead":
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
    case "file_change": // registry pathDetail mirrors this case list
      return str(args.file_path);
    case "Glob":
      return str(args.pattern);
    case "Grep": {
      const pattern = str(args.pattern);
      if (!pattern) return "";
      const where = args.path ? ` in ${str(args.path)}` : "";
      return `/${pattern}/${where}`;
    }
    case "WebFetch":
      return str(args.url);
    case "WebSearch":
      return str(args.query);
    // Skill — surface WHICH skill was invoked so a minimized card isn't just
    // a bare "Skill" badge. Args shape: { skill: "<name>", args?: "..." }.
    case "Skill":
      return str(args.skill);
    // Task/TodoWrite: `description`/todo list already covered by the
    // descriptor or too structured for a one-liner.
    case "Task":
    case "TodoWrite":
      return "";

    // SDK task management tools — surface the task ID or key identifiers.
    case "TaskCreate":
      return "";  // subject is already in the descriptor
    case "TaskUpdate":
      return str(args.taskId) ? `task ${str(args.taskId)}` : "";
    case "TaskGet":
      return str(args.taskId) ? `task ${str(args.taskId)}` : "";
    case "TaskStop":
      return str(args.task_id) ? `task ${str(args.task_id)}` : "";
    case "TaskOutput":
      return str(args.task_id) ? `task ${str(args.task_id)}` : "";
    case "TaskList":
      return "";

    // Agent / Workflow — descriptor covers the summary; show subagent type
    // or workflow name as the technical detail.
    case "Agent":
      return str(args.subagent_type) || "";
    case "Workflow":
      return str(args.name) || "";

    // Monitor — descriptor has the description; show a truncated command.
    case "Monitor": {
      const cmd = str(args.command).trim();
      return cmd.length > 80 ? cmd.slice(0, 77) + "…" : cmd;
    }

    // Cron — show schedule expression + truncated prompt.
    case "CronCreate": {
      const cron = str(args.cron);
      const prompt = str(args.prompt).trim();
      const shortPrompt = prompt.length > 40 ? prompt.slice(0, 37) + "…" : prompt;
      return cron ? `${cron}${shortPrompt ? ` ${shortPrompt}` : ""}` : shortPrompt;
    }
    case "CronDelete":
      return str(args.id) ? `job ${str(args.id)}` : "";

    // PushNotification — descriptor has the message; no additional detail.
    case "PushNotification":
      return "";

    default: {
      // Generic fallback for MCP / unknown tools: surface the first
      // recognizable scalar arg.
      for (const key of ["command", "file_path", "path", "file", "pattern", "url", "query"]) {
        const v = args[key];
        if (typeof v === "string" && v.trim()) return v.trim();
      }
      return "";
    }
  }
}

/** TASK-344: maps an Agent/Workflow card's tool_use_id → the tool cards that
 *  ran INSIDE that sub-agent (their parentToolUseId). Provided by AssistantTurn
 *  (which owns the merged call list) so AgentSubagentBody can render the child
 *  cards nested under their parent instead of flat in the timeline. Consumed
 *  recursively, so a sub-agent that itself spawns sub-agents nests too. */
export const ChildToolCallsContext = React.createContext<Map<string, ToolActivityCall[]>>(new Map());

/** True when the surrounding turn renders an inline AgentReportCard after its
 *  agents (full chat). The Agent card then omits its own closing response cap
 *  so a sub-agent's response appears once, in the report. Compact surfaces and
 *  the inspector modal keep the cap. */
export const AgentReportOwnsResponseContext = React.createContext(false);
