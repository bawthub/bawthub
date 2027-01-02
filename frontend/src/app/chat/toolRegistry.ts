/**
 * The one tool registry (TASK-1984): routing name → header chip, wrap default
 * and layout flags. Every tool call renders through ClaudeToolCallCard; look
 * tools up with `getToolMeta(call.name)` so Claude's `mcp__server__x`, Codex's
 * bare `x` and the Codex aliases (`shell` → Bash) resolve to one entry. A tool
 * that is not listed gets its family color (sections 1–3 below) and the
 * generic body.
 *
 * How an MCP tool's finished card behaves (outcome in the header, opens by
 * itself, body always shown) is on its entry in toolResults/summaries.ts; what
 * it draws under the body is in TOOL_FOOTERS (toolResults/registry.tsx).
 *
 * Body renderers dispatch on the same normalized name in ClaudeToolCallCard
 * (a switch, because AgentSubagentBody imports the card back and a module-level
 * component map would hit that cycle during evaluation).
 */

import {
  AppWindow,
  Brain,
  Eye,
  FileEdit,
  FilePlus,
  FolderSearch,
  Globe,
  ListChecks,
  ListTodo,
  MessageSquare,
  Search,
  Server,
  Terminal,
  Wrench,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { ToolChipFamily } from "@/lib/toolChipColors";
import { isMcpStyleToolName, normalizeToolName, parseNamespacedToolName } from "./toolPresentation";

type Tint = { tintBg: string; tintText: string; tintBorder: string };

export type ToolMeta = Tint & {
  icon: LucideIcon;
  /** Color family (see TOOL_FAMILIES). */
  family: ToolFamily;
  /** Initial output wrap; omitted follows the global preference. */
  defaultWrap?: boolean;
  /** Request-first layout with a live preview while the call runs. */
  inputFirst?: boolean;
  /** Header detail is `args.file_path` (filename-priority truncation). */
  pathDetail?: boolean;
  /** Header detail is this argument, as sent. */
  detailArg?: string;
  /** Container for a sub-agent's nested tool cards. */
  container?: boolean;
  /** Output has no wrap control (path/status only). */
  noWrap?: boolean;
};

/*
 * ── 1. Families: one color + default icon per kind of action ──────────────
 * Recolor a whole family here. Class strings must stay literal (Tailwind scans
 * them). In chat cards globals.css turns the text color into a solid fill
 * (`span[data-tool-chip]`); tintBg is the fallback elsewhere.
 * TASK-1999: chips paint with `toolChipColorStyle(family)` — the saved
 * Settings → Appearance color, else TOOL_CHIP_DEFAULTS (this tint's sRGB hex).
 */
const TOOL_FAMILIES = {
  shell:     { icon: Terminal,      tintBg: "bg-emerald-500/10", tintText: "text-emerald-300", tintBorder: "border-emerald-400/25" },
  read:      { icon: Eye,           tintBg: "bg-sky-500/10",     tintText: "text-sky-300",     tintBorder: "border-sky-400/25" },
  file:      { icon: FileEdit,      tintBg: "bg-amber-500/10",   tintText: "text-amber-300",   tintBorder: "border-amber-400/25" },
  search:    { icon: Search,        tintBg: "bg-violet-500/10",  tintText: "text-violet-300",  tintBorder: "border-violet-400/25" },
  web:       { icon: Globe,         tintBg: "bg-orange-500/10",  tintText: "text-orange-300",  tintBorder: "border-orange-400/25" },
  browser:   { icon: AppWindow,     tintBg: "bg-teal-500/10",    tintText: "text-teal-300",    tintBorder: "border-teal-400/25" },
  tasks:     { icon: ListChecks,    tintBg: "bg-lime-500/10",    tintText: "text-lime-300",    tintBorder: "border-lime-400/25" },
  messaging: { icon: MessageSquare, tintBg: "bg-pink-500/10",    tintText: "text-pink-300",    tintBorder: "border-pink-400/25" },
  memory:    { icon: Brain,         tintBg: "bg-indigo-500/10",  tintText: "text-indigo-300",  tintBorder: "border-indigo-400/25" },
  ops:       { icon: Server,        tintBg: "bg-rose-500/10",    tintText: "text-rose-300",    tintBorder: "border-rose-400/25" },
  // Agent/Workflow head the bracketed sub-agent group: one step above the others.
  agents:    { icon: Zap,           tintBg: "bg-violet-500/15",  tintText: "text-violet-200",  tintBorder: "border-violet-400/45" },
  harness:   { icon: Wrench,        tintBg: "bg-slate-500/10",   tintText: "text-slate-300",   tintBorder: "border-slate-400/25" },
  other:     { icon: Zap,           tintBg: "bg-cyan-500/10",    tintText: "text-cyan-300",    tintBorder: "border-cyan-400/25" },
} as const satisfies Record<ToolChipFamily, Tint & { icon: LucideIcon }>;

export type ToolFamily = keyof typeof TOOL_FAMILIES;

type ToolEntry = Omit<ToolMeta, keyof Tint | "icon" | "family"> & { family: ToolFamily; icon?: LucideIcon };

/*
 * ── 2. Exact names: tools with their own layout flags or icon ─────────────
 * Keyed by `normalizeToolName` (so `shell` lives under Bash and
 * `mcp__bawthub__ops_run` under `ops_run`).
 */
const TOOL_REGISTRY: Readonly<Record<string, ToolEntry>> = {
  // Shell calls show their input before the result; wrap is reader-controlled.
  Bash:         { family: "shell", inputFirst: true },
  PowerShell:   { family: "shell", inputFirst: true },
  Read:         { family: "read", pathDetail: true },
  View:         { family: "read", pathDetail: true },
  NotebookRead: { family: "read", pathDetail: true },
  Write:        { family: "file", icon: FilePlus, pathDetail: true },
  Edit:         { family: "file", pathDetail: true },
  MultiEdit:    { family: "file", pathDetail: true },
  NotebookEdit: { family: "file", pathDetail: true },
  file_change:  { family: "file", pathDetail: true, noWrap: true },
  Grep:         { family: "search" },
  Glob:         { family: "search", icon: FolderSearch, detailArg: "pattern" },
  LS:           { family: "search", icon: FolderSearch },
  WebFetch:     { family: "web", detailArg: "url" },
  WebSearch:    { family: "web", detailArg: "query" },
  Skill:        { family: "harness", detailArg: "skill" },
  TodoWrite:    { family: "tasks", icon: ListTodo },
  Task:         { family: "agents" },
  Agent:        { family: "agents", container: true },
  Workflow:     { family: "agents", container: true },
};

/*
 * ── 3. Families for everything else (color only, default layout) ──────────
 * Exact names first, then the longest matching prefix, then the MCP server.
 */
const FAMILY_BY_NAME: Readonly<Record<string, ToolFamily>> = {
  // Legacy shell/file names from older harnesses (color only; bodies stay generic).
  exec: "shell", bash: "shell",
  read: "read", edit: "file", write: "file",
  web_search: "web", web_fetch: "web", x_search: "web", x_counts: "web",
  browser: "browser", web_browse: "browser",
  TaskCreate: "tasks", TaskUpdate: "tasks", TaskGet: "tasks", TaskList: "tasks", update_plan: "tasks",
  SendMessage: "messaging", AskUserQuestion: "messaging", ListAgents: "messaging", notify_user: "messaging",
  profile: "memory", activity_get: "memory",
  ToolSearch: "harness", ScheduleWakeup: "harness", schedule_wakeup: "harness",
  Monitor: "harness", TaskStop: "harness", CronCreate: "harness", CronDelete: "harness", CronList: "harness",
  EnterPlanMode: "harness", ExitPlanMode: "harness", initiative_state: "harness",
};

const FAMILY_BY_PREFIX: ReadonlyArray<readonly [string, ToolFamily]> = [
  ["browser_", "browser"],
  ["tasks_", "tasks"], ["steps_", "tasks"], ["projects_", "tasks"],
  ["bots_", "messaging"],
  ["working_memory_", "memory"], ["companion_memory_", "memory"], ["messages_", "memory"],
  ["context_", "memory"], ["sessions_", "memory"],
  ["ops_", "ops"], ["system_", "ops"],
  ["self_", "harness"], ["agent_context_", "harness"],
];

/** MCP servers whose whole tool set is one family. */
const FAMILY_BY_MCP_SERVER: Readonly<Record<string, ToolFamily>> = {
  playwright: "browser",
  crawl4ai: "web",
};

function familyFor(rawName: string, name: string): ToolFamily {
  const exact = FAMILY_BY_NAME[name];
  if (exact) return exact;
  for (const [prefix, family] of FAMILY_BY_PREFIX) if (name.startsWith(prefix)) return family;
  const server = parseNamespacedToolName(rawName)?.namespace;
  return (server && FAMILY_BY_MCP_SERVER[server]) || "other";
}

function build(entry: ToolEntry): ToolMeta {
  const { icon, ...tint } = TOOL_FAMILIES[entry.family];
  return { ...tint, icon: entry.icon ?? icon, ...entry } as ToolMeta;
}

const REGISTRY_META = new Map(Object.entries(TOOL_REGISTRY).map(([k, v]) => [k, build(v)]));
// One shared object per family/layout pair, so both forms of a tool resolve to
// the same meta (`tasks_get` === `mcp__bawthub__tasks_get`).
const FAMILY_META = new Map<string, ToolMeta>();

export const DEFAULT_TOOL_META: ToolMeta = build({ family: "other" });

/** Registry entry for a raw tool name; MCP tools (either form) are input-first. */
export function getToolMeta(name: string): ToolMeta {
  const normalized = normalizeToolName(name);
  const entry = REGISTRY_META.get(normalized);
  if (entry) return entry;
  const family = familyFor(name, normalized);
  const inputFirst = isMcpStyleToolName(name);
  if (family === "other" && !inputFirst) return DEFAULT_TOOL_META;
  const key = `${family}:${inputFirst}`;
  let meta = FAMILY_META.get(key);
  if (!meta) {
    meta = build(inputFirst ? { family, inputFirst } : { family });
    FAMILY_META.set(key, meta);
  }
  return meta;
}
