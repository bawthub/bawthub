/**
 * taskAgentPrompt — the "Copy agent prompt" text for a task.
 *
 * Pure: takes a task snapshot (+ optional project context) and returns a
 * self-contained briefing for a BawtHub agent. Goals:
 *   - the agent gets the task's CURRENT state (status, owner, checklist with
 *     step IDs, dependencies, existing response) so it needn't re-read it;
 *   - instructions match that state (don't "claim NOW" a task already in
 *     REVIEW/COMPLETED);
 *   - updates go through the bawthub MCP task tools with every ID pre-filled.
 *
 * Tool names/semantics mirror agent-skills `bawthub-mcp/references/tasks.md`.
 */

import type { AgentStep, AgentTask } from "@/app/tasks/api";
import { OUTCOME_FIELD_RULE } from "@/lib/taskOutcome";

/** Step outputs longer than this are clipped; `tasks_get` has the full text. */
export const STEP_OUTPUT_PREVIEW_CHARS = 400;

export interface AgentPromptOptions {
  /** Project briefing text (from /api/tasks/projects/:id/context), if loaded. */
  projectContext?: string | null;
  /** Snapshot time; rendered so the agent knows how fresh the state is. */
  copiedAt?: Date;
  /** Review/closure policy rendered from {@link TASK_COPY_POLICY_KEY}; null when unavailable. */
  policy?: string | null;
}

/** Prompt-registry key for the review and closure policy lines. */
export const TASK_COPY_POLICY_KEY = "agents.task_copy_policy";

/** The registry-owned review/closure policy rendered for one task, or null. */
export async function renderTaskCopyPolicy(taskId: string, request: typeof fetch = fetch): Promise<string | null> {
  const response = await request(
    `/api/chat/proxy/v1/prompts/${encodeURIComponent(TASK_COPY_POLICY_KEY)}/preview?scope_type=global`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ required_vars: ["task_id"], variables: { task_id: taskId } }),
    },
  );
  const payload = (await response.json().catch(() => null)) as { valid?: boolean; rendered_preview?: unknown } | null;
  const rendered = payload?.rendered_preview;
  if (!response.ok || payload?.valid === false || typeof rendered !== "string" || !rendered.trim()) return null;
  return rendered.trim();
}

/** Demote markdown headings so embedded text nests under our own sections. */
function demoteHeadings(text: string, levels = 2): string {
  const prefix = "#".repeat(levels);
  return text.replace(/^(#{1,6})(\s)/gm, (_m, hashes: string, ws: string) =>
    `${(prefix + hashes).slice(0, 6)}${ws}`,
  );
}

function stepLine(step: AgentStep): string[] {
  const lines = [`- [${step.status}] ${step.title} (${step.type}) — step_id: \`${step.id}\``];
  if (step.filePath) lines.push(`  file: ${step.filePath}`);
  const output = step.output?.trim();
  if (output) {
    const clipped = output.length > STEP_OUTPUT_PREVIEW_CHARS
      ? `${output.slice(0, STEP_OUTPUT_PREVIEW_CHARS)}… (clipped; tasks_get for full output)`
      : output;
    lines.push(`  output: ${clipped.replace(/\n/g, "\n  ")}`);
  }
  return lines;
}

/** What the agent should do given where the task currently is. */
function stateGuidance(task: AgentTask): string[] {
  const id = task.shortId;
  switch (task.status) {
    case "QUEUED":
    case "PLANNING":
    case "REFINED":
      return [
        "Not started. Link this turn and move it to IN_PROGRESS before doing the work:",
        `\`tasks_update(task_id="${id}", status="IN_PROGRESS", bot_id=<your bot_id>, model_id=<your exact model id>, associate_current_turn=true)\``,
        ...(task.planned ? [] : ["The task is not marked planned — if the checklist is empty or thin, write the plan with `steps_add` first."]),
      ];
    case "IN_PROGRESS":
      return [
        `Already IN_PROGRESS${task.agentBotId ? ` (owner: ${task.agentBotId})` : ""}. Continue from the checklist; don't reset finished steps.`,
        `Link this turn: \`tasks_associate_current(task_id="${id}")\``,
      ];
    case "FAILED":
      return [
        "A previous attempt FAILED — read Current response for why before retrying.",
        `To retry: \`tasks_update(task_id="${id}", status="IN_PROGRESS", bot_id=<your bot_id>, model_id=<your exact model id>, associate_current_turn=true)\``,
      ];
    case "REVIEW":
      return [
        "Work is already submitted. Do NOT move it back to IN_PROGRESS just to look at it.",
        `${task.coordinatorBotId ?? "A coordinator"} checks it and closes it COMPLETED, sends it back, or moves it to NEEDS_USER when only the user can take the next step.`,
        "If asked to change it: link the turn, make the change, and update `response`/`outcome`; follow the closure rule below.",
        `Link this turn: \`tasks_associate_current(task_id="${id}")\``,
      ];
    case "NEEDS_USER":
      return [
        "Waiting on the user: `checkLinks` says where and for what. Do NOT move it back to IN_PROGRESS just to look at it.",
        "When they have answered, link the turn and move it on: IN_PROGRESS to carry on, or REVIEW when the work is finished.",
        `Link this turn: \`tasks_associate_current(task_id="${id}")\``,
      ];
    case "BLOCKED":
      return [
        `Status is BLOCKED — waiting on the user${task.blockedReason ? `: ${task.blockedReason}` : ""}.`,
        "Do not resume implementation until that is resolved. When it is, link the turn and move the task to IN_PROGRESS (that clears the reason).",
        `Link this turn: \`tasks_associate_current(task_id="${id}")\``,
      ];
    case "WAITING":
      return [
        `Status is WAITING on a ${(task.waitingOn ?? "external").toLowerCase()}${task.waitingReason ? `: ${task.waitingReason}` : ""}.`,
        "The work is built; it is parked until that happens. When it does, link the turn and move the task on (IN_PROGRESS to finish activation, or REVIEW/COMPLETED). Leaving WAITING clears the reason.",
        `Link this turn: \`tasks_associate_current(task_id="${id}")\``,
      ];
    case "BUG":
      return [
        "Status is BUG — locked for human review. Agents cannot change the status (server-enforced); you may still update steps, response, and other fields.",
      ];
    case "COMPLETED":
    case "CANCELLED":
    case "DELETED":
      return [
        `Task is ${task.status}. Don't reopen it or change its status unless the user asks; create a follow-up task for new work.`,
      ];
  }
}

export function buildAgentPrompt(task: AgentTask, opts: AgentPromptOptions = {}): string {
  const id = task.shortId;
  const lines: string[] = [];
  const push = (...l: string[]) => lines.push(...l);

  push(`# ${id}: ${task.title}`, "");

  // ── Current state ──
  const copiedAt = (opts.copiedAt ?? new Date()).toISOString();
  push(`## Current state (snapshot ${copiedAt})`, "");
  push(`- Task: ${id} (id \`${task.id}\`) — either ID works in every task tool`);
  push(`- Status: ${task.status} · Priority: ${task.priority} · Planned: ${task.planned ? "yes" : "no"}`);
  push(`- Owner bot: ${task.agentBotId ?? "unassigned"} · Model: ${task.modelId ?? "unset"}`);
  if (task.project) push(`- Project: ${task.project.name} (project_id \`${task.project.id}\`)`);
  if (task.dependsOn.length) {
    push(`- Depends on: ${task.dependsOn.map((d) => `${d.shortId} "${d.title}" [${d.status}]`).join("; ")}`);
  }
  push(`- Last updated: ${task.updatedAt}`, "");

  if (task.outcome?.trim()) push("## Outcome", "", task.outcome.trim(), "");
  if (task.description?.trim()) push("## Description", "", task.description.trim(), "");

  if (task.steps.length) {
    const done = task.steps.filter((s) => s.status === "COMPLETED" || s.status === "SKIPPED").length;
    push(`## Checklist (${done}/${task.steps.length} done)`, "");
    for (const step of [...task.steps].sort((a, b) => a.orderIndex - b.orderIndex)) push(...stepLine(step));
    push("");
  } else {
    push("## Checklist", "", "No steps yet.", "");
  }

  if (task.response?.trim()) push("## Current response", "", task.response.trim(), "");
  if (task.imageUrls.length) push("## Attachments", "", ...task.imageUrls.map((u) => `- ${u}`), "");

  if (task.project) {
    const ctx = opts.projectContext?.trim();
    push("## Project context", "");
    push(ctx ? demoteHeadings(ctx) : `Not inlined — read it with \`projects_get_context(project_id="${task.project.id}")\`.`);
    push("");
  }

  // ── What to do now ──
  push("## What to do", "", ...stateGuidance(task), "");

  // ── MCP update reference (IDs pre-filled) ──
  push("## Updating this task (bawthub MCP tools)", "");
  push("The snapshot above is current as of copy time — no need to re-read it first. Use `tasks_get` only if you suspect it changed.", "");
  push(`- Report model: \`tasks_update(task_id="${id}", model_id=<your exact model id>)\``);
  push(`- Step progress: \`steps_update(task_id="${id}", step_id=<step_id>, status="RUNNING"|"COMPLETED"|"FAILED"|"SKIPPED", output=<what happened>)\``);
  push(`  - batch: \`steps_update(task_id="${id}", updates=[{"step_id": ..., "status": ..., "output": ...}])\``);
  push(`  - add steps: \`steps_add(task_id="${id}", steps=[{"title": ..., "type": "EDIT_FILE"}])\` (types: PLAN, READ_FILE, EDIT_FILE, CREATE_FILE, DELETE_FILE, RUN_COMMAND, SEARCH, ASK_USER, REVIEW)`);
  push(`- Record completion evidence: \`tasks_update(task_id="${id}", response=<review or Tier-0 self-check, attributable pushed commit, test/live receipt>, outcome=<plain-language change>, bot_id=<your bot_id>)\``);
  push(`  - ${OUTCOME_FIELD_RULE}`);
  push(opts.policy?.trim() || `- Review and closure policy: not inlined; read the \`${TASK_COPY_POLICY_KEY}\` prompt or follow your agent-system skill.`);
  push(`- Failure: \`tasks_update(task_id="${id}", status="FAILED", response=<why>, bot_id=<your bot_id>)\``);

  return lines.join("\n");
}
