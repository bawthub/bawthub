/**
 * PM-cron planning nudge (TASK-1433). The body lives in the llm-bawt prompt
 * registry as `agents.project_planning`; llm-bawt serves its packaged default
 * when the tenant has no row, so there is no second copy here.
 */
import { OUTCOME_SPEC_CLAUSE } from "@/lib/taskOutcome";
import { fetchPromptTemplate, renderTaskPromptTemplate, type FetchPromptTemplateOptions } from "./taskPromptTemplate";

export const PLANNING_PROMPT_KEY = "agents.project_planning";

export function loadPlanningTemplate(llmUrl: string, options?: FetchPromptTemplateOptions): Promise<string | null> {
  return fetchPromptTemplate(PLANNING_PROMPT_KEY, llmUrl, options);
}

export function renderPlanningMessage(
  template: string,
  input: { projectName: string; taskLines: string; projectContext: string | null },
): string {
  return renderTaskPromptTemplate(template, {
    project_name: input.projectName,
    task_lines: input.taskLines,
    outcome_spec_clause: OUTCOME_SPEC_CLAUSE,
    project_context: input.projectContext || "(none)",
    // Declared registry var; the agent reads it as each task's own PATCH URL.
    taskUrl: "{taskUrl}",
  }).trimEnd();
}
