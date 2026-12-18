import type { ToolActivityCall } from "../activity/agentActivity";
import { normalizeToolName } from "../toolPresentation";
import { clip, finishedResult, num, plural, str, toolArgs, unwrapToolResult } from "./parse";
import { parseTaskRow, type TaskRow } from "./taskResults";
import { receipt } from "./taskWriteResults";

interface Project {
  name: string;
  description?: string;
  instructions?: string;
  owner?: string;
  taskCount?: number;
  tasks: TaskRow[];
}

function projectOf(value: unknown): Project | null {
  const raw = receipt(value);
  const name = str(raw?.name);
  if (!raw || !name || !str(raw.id)) return null;
  return {
    name, description: str(raw.description), instructions: str(raw.contextPrompt), owner: str(raw.agentBotId),
    taskCount: num(raw.taskCount), tasks: Array.isArray(raw.tasks) ? raw.tasks.map(parseTaskRow).filter((task): task is TaskRow => task !== null) : [],
  };
}

type ProjectView =
  | { kind: "project"; action?: string; project: Project }
  | { kind: "list"; projects: Project[]; total?: number }
  | { kind: "deleted"; ref?: string };

export function parseProjectResult(call: Pick<ToolActivityCall, "name" | "arguments">, result: unknown): ProjectView | null {
  const name = normalizeToolName(call.name);
  return unwrapToolResult<ProjectView>(result, value => {
    if (name === "projects_get_context") {
      const match = typeof value === "string" ? /^# ([^\r\n]+)\r?\n\r?\n## Context\r?\n([\s\S]*)$/.exec(value.trimEnd()) : null;
      return match ? { kind: "project", project: { name: match[1], instructions: str(match[2]), tasks: [] } } : null;
    }
    const raw = receipt(value);
    if (name === "projects_list") {
      // TASK-3398: the chat path stores a one-project list as that bare project row.
      const list = Array.isArray(raw?.projects) ? raw.projects : Array.isArray(value) ? value
        : raw && "id" in raw && "name" in raw ? [raw] : null;
      if (!list) return null;
      const projects = list.map(projectOf).filter((project): project is Project => project !== null);
      return projects.length === list.length ? { kind: "list", projects, total: num(raw?.total) } : null;
    }
    if (name === "projects_delete") return raw?.ok === true ? { kind: "deleted", ref: str(toolArgs(call.arguments).project_id) } : null;
    const project = projectOf(raw?.project ?? raw);
    if (!project) return null;
    return { kind: "project", action: name === "projects_create" ? "Created project" : name === "projects_update" ? "Updated project" : undefined, project };
  });
}

export function projectSummary(call: ToolActivityCall): string | null {
  const value = finishedResult(call, raw => parseProjectResult(call, raw));
  if (!value) return null;
  if (value.kind === "list") return value.total != null && value.total > value.projects.length
    ? `${value.projects.length} of ${plural(value.total, "project")}` : plural(value.projects.length, "project");
  if (value.kind === "deleted") return "Deleted project";
  return [value.action, clip(value.project.name, 75), value.project.taskCount != null ? plural(value.project.taskCount, "task") : undefined].filter(Boolean).join(" · ");
}
