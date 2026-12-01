"use client";

import { readImageLabels } from "@/lib/taskImageLabels";
import type { AgentTask, AgentProject } from "./api";
import { formatTaskAttachments } from "@/lib/taskAttachmentUrls";
import { TASK_STATUS_INFO, type TaskStatus } from "@/lib/taskStatuses";
import { getClientOrigin } from "@/lib/agentOrigin";

// ── Prompt template cache (fetched from /tools/prompts system) ──

const PROMPT_CACHE_TTL = 5 * 60 * 1000; // 5 min
const promptCache: Record<string, { body: string; fetchedAt: number }> = {};

/**
 * Fetch a dispatch template from the prompt registry. llm-bawt already falls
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

/** Test seam: forget cached templates so a test can serve a failing load. */
export function clearPromptTemplateCache(): void {
  for (const key of Object.keys(promptCache)) delete promptCache[key];
}

function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in vars ? vars[key] : match,
  );
}

function currentOrigin(): string {
  return getClientOrigin();
}

// ── Visible chat messages (simple, not templated) ──

export function buildTaskChatMessage(task: AgentTask, note?: string, origin = currentOrigin()): string {
  const lines: string[] = [];

  lines.push(`Please work on task ${task.shortId}: ${task.title}`);

  if (task.description?.trim()) {
    lines.push("");
    lines.push("Task description:");
    lines.push(task.description.trim());
  }

  if (task.project?.name) {
    lines.push("");
    lines.push(`Project: ${task.project.name}`);
  }

  const attachments = formatTaskAttachments(task.imageUrls, origin, readImageLabels(task.imageLabels));
  if (attachments) {
    lines.push("");
    lines.push(attachments);
  }

  if (task.steps.length > 0) {
    lines.push("");
    lines.push("Current steps:");
    for (const step of task.steps) {
      const prefix = step.status === "COMPLETED" ? "[done]" : "[todo]";
      lines.push(`- ${prefix} ${step.title}`);
    }
  }

  if (note?.trim()) {
    lines.push("");
    lines.push("## Additional Instructions");
    lines.push("");
    lines.push(note.trim());
  }

  lines.push("");
  lines.push("Keep the linked task state up to date while you work, and give a concise summary when you're done.");

  return lines.join("\n");
}

export function buildTaskPlanningChatMessage(task: AgentTask, note?: string, origin = currentOrigin()): string {
  const lines: string[] = [];

  lines.push(`Please plan task ${task.shortId}: ${task.title}`);

  if (task.description?.trim()) {
    lines.push("");
    lines.push("Current task description:");
    lines.push(task.description.trim());
  }

  if (task.project?.name) {
    lines.push("");
    lines.push(`Project: ${task.project.name}`);
  }

  const attachments = formatTaskAttachments(task.imageUrls, origin, readImageLabels(task.imageLabels));
  if (attachments) {
    lines.push("");
    lines.push(attachments);
  }

  if (task.steps.length > 0) {
    lines.push("");
    lines.push("Existing steps (refine if needed):");
    for (const step of task.steps) {
      const prefix = step.status === "COMPLETED" ? "[done]" : "[todo]";
      lines.push(`- ${prefix} ${step.title}`);
    }
  }

  if (note?.trim()) {
    lines.push("");
    lines.push("## Additional Instructions");
    lines.push("");
    lines.push(note.trim());
  }

  lines.push("");
  lines.push("Planning mode: fill in or improve requirements/spec and actionable steps. Do not execute implementation in this planning run.");

  return lines.join("\n");
}

export function buildProjectPlanChatMessage(project: AgentProject): string {
  return `Please review and plan project: ${project.name}`;
}

// ── Model request body ──

/**
 * What the bot actually receives for a dispatch. The visible chat message is
 * for the user; it repeats the title, description, project and attachments the
 * system prompt's task context already carries, so the request sends the system
 * prompt plus only the user's note (TASK-1969).
 */
export function buildDispatchRequestContent(systemPrompt: string, note?: string): string {
  const trimmed = note?.trim();
  return trimmed ? `${systemPrompt}\n\n## Additional instructions\n\n${trimmed}` : systemPrompt;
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

function buildTaskContext(
  task: AgentTask,
  projectContext?: string,
  includeSteps = false,
  origin = currentOrigin(),
): string {
  const sections: string[] = [];

  sections.push(`# ${task.shortId}: ${task.title}`);

  if (task.description?.trim()) {
    sections.push(task.description.trim());
  }

  if (task.project) {
    sections.push(`Project: ${task.project.name}`);
    if (projectContext?.trim()) {
      sections.push(`## Project Context\n\n${projectContext.trim()}`);
    }
  }

  const attachments = formatTaskAttachments(task.imageUrls, origin, readImageLabels(task.imageLabels));
  if (attachments) sections.push(attachments);

  if (includeSteps && task.steps.length > 0) {
    const stepLines = task.steps.map((step) => {
      const check = step.status === "COMPLETED" ? "x" : " ";
      return `- [${check}] ${step.title} (${step.type})${step.id ? `  [id: ${step.id}]` : ""}`;
    });
    sections.push(`## Steps\n${stepLines.join("\n")}`);
  }

  return sections.join("\n\n");
}

/**
 * Lightweight task context for review dispatches — omits the full description
 * (which the bot already worked on) and points at the task tools for it.
 */
function buildTaskContextLite(
  task: AgentTask,
  projectContext?: string,
  includeSteps = false,
  origin = currentOrigin(),
): string {
  const sections: string[] = [];

  sections.push(`# ${task.shortId}: ${task.title}`);
  sections.push(`Status: ${task.status} | Priority: ${task.priority}`);

  if (task.project) {
    sections.push(`Project: ${task.project.name}`);
  }

  // Don't inline the full description — it can be 5-8KB of spec the bot already wrote.
  if (task.description?.trim()) {
    // Show just the first ~200 chars as a reminder
    const preview = task.description.trim().slice(0, 200);
    const truncated = task.description.trim().length > 200 ? "…" : "";
    sections.push(`## Task Summary\n\n${preview}${truncated}`);
    sections.push(`Read the full description of ${task.shortId} with the task tools if you need it.`);
  }

  if (projectContext?.trim()) {
    sections.push(`## Project Context\n\n${projectContext.trim()}`);
  }

  const attachments = formatTaskAttachments(task.imageUrls, origin, readImageLabels(task.imageLabels));
  if (attachments) sections.push(attachments);

  if (includeSteps && task.steps.length > 0) {
    const stepLines = task.steps.map((step) => {
      const check = step.status === "COMPLETED" ? "x" : " ";
      return `- [${check}] ${step.title} (${step.type})${step.id ? `  [id: ${step.id}]` : ""}`;
    });
    sections.push(`## Steps\n${stepLines.join("\n")}`);
  }

  return sections.join("\n\n");
}

export function buildProjectDetails(project: AgentProject): string {
  const sections: string[] = [];

  if (project.description?.trim()) {
    sections.push(`## Description\n\n${project.description.trim()}`);
  }
  if (project.contextPrompt?.trim()) {
    sections.push(`## Context\n\n${project.contextPrompt.trim()}`);
  }
  const tasks = project.tasks ?? [];
  if (tasks.length > 0) {
    const taskLines = tasks.map((t) => {
      const statusTag = t.status === "COMPLETED" ? "[done]"
        : t.status === "IN_PROGRESS" || t.status === "PLANNING" ? "[active]"
        : t.status === "REFINED" ? "[refined]"
        : t.status === "REVIEW" ? "[review]"
        : t.status === "BLOCKED" ? "[blocked on the user]"
        : t.status === "WAITING" ? "[waiting]"
        : `[${(TASK_STATUS_INFO[t.status as TaskStatus]?.label ?? String(t.status)).toLowerCase()}]`;
      const stepsNote = t.steps.length > 0 ? ` (${t.steps.length} steps)` : "";
      return `- ${statusTag} ${t.shortId}: ${t.title} [${t.priority}]${stepsNote}`;
    });
    sections.push(`## Tasks\n\n${taskLines.join("\n")}`);
  }

  return sections.join("\n\n");
}

// ── Task Spec prompt (template: agents.task_spec) ──

export async function buildSpecPrompt(
  task: AgentTask,
  origin: string,
  projectContext?: string,
): Promise<string> {
  const template = await fetchPromptTemplate("agents.task_spec");
  return renderTemplate(template, {
    task_context: buildTaskContext(task, projectContext, false, origin),
  });
}

// ── Task Execution prompt (template: agents.task_execution) ──

export async function buildTaskExecutionPrompt(
  task: AgentTask,
  origin: string,
  projectContext?: string,
): Promise<string> {
  const template = await fetchPromptTemplate("agents.task_execution");
  return renderTemplate(template, {
    task_context: buildTaskContext(task, projectContext, true, origin),
  });
}

// ── Project Plan prompt (template: agents.project_plan) ──

export async function buildProjectPlanPrompt(
  project: AgentProject,
  origin: string,
  projectContext?: string,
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
  return renderTemplate(template, vars);
}

// ── Review Dispatch prompt (sent when human requests changes) ──

export async function buildReviewDispatchPrompt(
  task: AgentTask,
  reviewComment: string,
  origin: string,
  projectContext?: string,
): Promise<string> {
  const template = await fetchPromptTemplate("agents.review");
  return renderTemplate(template, {
    task_context: buildTaskContextLite(task, projectContext, true, origin),
    review_comment: reviewComment,
    previous_response: task.response ?? "",
    ...legacyReviewVars(task),
  });
}

/**
 * The agents.review default before TASK-1548 still names {task_url} and
 * {finish_instruction}. Until a tenant's row follows the new default, fill them
 * with the short ID and an empty hint so nothing renders as a raw placeholder
 * or a URL. Remove once no tenant row can carry the old body.
 */
function legacyReviewVars(task: AgentTask): Record<string, string> {
  return { task_url: task.shortId, finish_instruction: "" };
}
