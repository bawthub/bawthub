"use client";

import type { AgentProject, AgentTask } from "./api";
import { TASK_STATUS_INFO, type TaskStatus } from "@/lib/taskStatuses";

// ── Prompt template cache (fetched from /tools/prompts system) ──

const PROMPT_CACHE_TTL = 5 * 60 * 1000; // 5 min
const promptCache: Record<string, { body: string; fetchedAt: number }> = {};

/**
 * Fetch a prompt template from the prompt registry. llm-bawt already falls
 * back to its packaged default when no row exists, so a failure here means the
 * backend is unreachable; the dispatch fails loudly instead of sending a
 * hand-kept copy of the prompt (TASK-1548).
 */
async function fetchPromptTemplate(key: string): Promise<string> {
  const cached = promptCache[key];
  if (cached && Date.now() - cached.fetchedAt < PROMPT_CACHE_TTL) {
    return cached.body;
  }

  const resp = await fetch(
    `/api/chat/proxy/v1/prompts/${encodeURIComponent(key)}?scope_type=global`,
    { cache: "no-store" },
  );
  if (!resp.ok) {
    throw new Error(`Could not load the ${key} prompt (HTTP ${resp.status})`);
  }
  const data = await resp.json();
  if (typeof data.body !== "string") {
    throw new Error(`The ${key} prompt has no body`);
  }
  // Backend stores escaped braces ({{x}}) for literals — unescape so
  // JSON examples like {"status": "..."} render correctly. Mirrors the
  // server-side dispatch route and /api/tasks/docs.
  const body = data.body.replace(/\{\{([^{}]*)\}\}/g, "{$1}");
  promptCache[key] = { body, fetchedAt: Date.now() };
  return body;
}

function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in vars ? vars[key] : match,
  );
}

// ── Shared helpers ──

export async function fetchProjectContext(projectId?: string | null): Promise<string | undefined> {
  if (!projectId) return undefined;

  try {
    const response = await fetch(`/api/tasks/projects/${projectId}/context`, { cache: "no-store" });
    if (!response.ok) return undefined;
    const text = await response.text();
    return text.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** A project with its tasks as light board rows, which count steps instead of carrying them. */
export type PlannedProject = Pick<AgentProject, "id" | "name" | "description" | "contextPrompt"> & {
  tasks: Array<Pick<AgentTask, "shortId" | "title" | "status" | "priority"> & { stepsTotal: number }>;
};

export function buildProjectDetails(project: Omit<PlannedProject, "id" | "name">): string {
  const sections: string[] = [];

  if (project.description?.trim()) {
    sections.push(`## Description\n\n${project.description.trim()}`);
  }
  if (project.contextPrompt?.trim()) {
    sections.push(`## Context\n\n${project.contextPrompt.trim()}`);
  }
  if (project.tasks.length > 0) {
    const taskLines = project.tasks.map((t) => {
      const statusTag = t.status === "COMPLETED" ? "[done]"
        : t.status === "IN_PROGRESS" || t.status === "PLANNING" ? "[active]"
        : t.status === "REFINED" ? "[refined]"
        : t.status === "REVIEW" ? "[review]"
        : t.status === "NEEDS_USER" ? "[needs user]"
        : t.status === "BLOCKED" ? "[blocked on the user]"
        : t.status === "WAITING" ? "[waiting]"
        : `[${(TASK_STATUS_INFO[t.status as TaskStatus]?.label ?? String(t.status)).toLowerCase()}]`;
      const stepsNote = t.stepsTotal > 0 ? ` (${t.stepsTotal} steps)` : "";
      return `- ${statusTag} ${t.shortId}: ${t.title} [${t.priority}]${stepsNote}`;
    });
    sections.push(`## Tasks\n\n${taskLines.join("\n")}`);
  }

  return sections.join("\n\n");
}

// ── Project Plan prompt (template: agents.project_plan) ──

export async function buildProjectPlanPrompt(
  project: PlannedProject,
  origin: string,
  projectContext?: string,
  note?: string,
): Promise<string> {
  const projectUrl = `${origin}/api/tasks/projects/${project.id}`;
  const vars: Record<string, string> = {
    project_name: project.name,
    project_details: buildProjectDetails(project),
    project_context: projectContext?.trim() ?? "",
    tasks_url: `${origin}/api/tasks/tasks`,
    project_url: projectUrl,
    project_id: project.id,
    next_steps_url: `${projectUrl}/next-steps`,
  };

  const template = await fetchPromptTemplate("agents.project_plan");
  const prompt = renderTemplate(template, vars);
  return note?.trim() ? `${prompt}\n\n## Additional instructions\n\n${note.trim()}` : prompt;
}
