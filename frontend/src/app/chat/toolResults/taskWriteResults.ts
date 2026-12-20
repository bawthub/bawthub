import type { ToolActivityCall } from "../activity/agentActivity";
import { normalizeToolName } from "../toolPresentation";
import { asRecord, clip, finishedResult, humanize, num, plural, str, toolArgs, unwrapToolResult, type Json } from "./parse";
import { parseTaskRow, type TaskRow } from "./taskResults";

export function receipt(value: unknown): Json | null {
  const raw = asRecord(value);
  return raw && raw.error == null && raw.isError !== true && raw.ok !== false ? raw : null;
}

export function taskRef(value: unknown): string | undefined {
  const ref = str(value);
  return ref && /^TASK-\d+$/.test(ref) ? ref : undefined;
}

export function fieldLabel(field: string): string {
  return humanize(field.replace(/([a-z])([A-Z])/g, "$1 $2"));
}

const TASK_FIELDS: Record<string, string> = {
  agentBotId: "Owner", modelId: "Model", projectId: "Project", blockedReason: "Reason blocked",
  waitingOn: "Waiting on", waitingReason: "Reason for waiting", focusRank: "Focus position",
  imageUrlsAdd: "Images added", imageUrlsRemove: "Images removed", imageLabelsSet: "Image labels",
  replaceResults: "Result images", checkLinks: "Where to check",
};

export interface FieldChange {
  label: string;
  before?: string;
  after?: string;
}

export function displayValue(value: unknown): string | undefined {
  if (value === null) return "Cleared";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string") return str(value) ?? "Empty";
  if (typeof value === "number") return String(value);
  return undefined;
}

export interface TaskWrite {
  action: string;
  shortId?: string;
  reference?: string;
  task?: TaskRow;
  outcome?: string;
  submittedOutcome?: string;
  fields?: FieldChange[];
  notes?: string[];
  dependencies?: TaskRow[];
}

function association(raw: Json): TaskWrite | null {
  // A turn linked by the task's internal id (no TASK-N in the receipt) still
  // reads as a link; the id itself stays in Raw.
  const ref = taskRef(raw.taskRef);
  const link = asRecord(raw.association);
  if (!str(raw.taskRef) || raw.ok !== true || !link || typeof link.isPrimary !== "boolean") return null;
  const memory = asRecord(raw.workingMemoryLink);
  return {
    action: "Linked this turn", shortId: ref,
    notes: [link.isPrimary ? "Primary task for this turn" : "Also linked to this turn",
      memory?.state === "linked" ? "Linked in working memory" : ""].filter(Boolean),
  };
}

function changedFields(raw: Json, task: Json): FieldChange[] | undefined {
  if (!Array.isArray(raw.updated)) return undefined;
  return raw.updated.flatMap(entry => {
    const change = asRecord(entry);
    const key = str(entry) ?? str(change?.field);
    if (!key) return [];
    // A compact receipt lists confirmed fields but may omit their values.
    // In particular, don't substitute the input for a missing saved outcome.
    const value = change && "new" in change ? change.new : key === "projectId" ? asRecord(task.project)?.name ?? task[key] : task[key];
    const label = Object.hasOwn(TASK_FIELDS, key) ? TASK_FIELDS[key] : fieldLabel(key);
    return [{ label, before: displayValue(change?.old), after: displayValue(value) }];
  });
}

const ACTIONS: Record<string, string> = {
  tasks_create: "Created task", tasks_update: "Updated task", tasks_promote: "Promoted task",
  tasks_regenerate: "Regenerated task", tasks_add_dependency: "Added dependency", tasks_remove_dependency: "Removed dependency",
};

export function parseTaskWrite(call: Pick<ToolActivityCall, "name" | "arguments">, result: unknown): TaskWrite | null {
  const name = normalizeToolName(call.name);
  const args = toolArgs(call.arguments);
  return unwrapToolResult(result, value => {
    const raw = receipt(value);
    if (!raw) return null;
    if (name === "tasks_associate_current") return association(raw);
    if (name === "tasks_delete") return raw.ok === true ? { action: "Deleted task", reference: str(args.task_id) } : null;
    if (name === "tasks_update") {
      const linked = association(raw);
      if (linked) return linked;
    }
    const taskData = asRecord(raw.task) ?? raw;
    const task = parseTaskRow(taskData);
    if (!task || !task.status || !Object.hasOwn(ACTIONS, name)) return null;
    const nestedLink = asRecord(raw.currentTurnAssociation);
    const notes = [nestedLink && (association(nestedLink) ? "Linked this turn" : str(nestedLink.error)), str(raw.turnImagesError)]
      .filter((note): note is string => !!note);
    const dependencies = Array.isArray(taskData.dependsOn) && name.endsWith("_dependency")
      ? taskData.dependsOn.map(edge => parseTaskRow(asRecord(edge)?.dependsOn ?? edge)).filter((row): row is TaskRow => row !== null)
      : undefined;
    const fields = changedFields(raw, taskData);
    return {
      action: fields?.length === 0 ? "No fields updated" : ACTIONS[name], shortId: task.shortId,
      task, outcome: str(taskData.outcome), fields, notes, dependencies,
      submittedOutcome: Array.isArray(raw.updated) && raw.updated.includes("outcome") && !Object.hasOwn(taskData, "outcome") ? str(args.outcome) : undefined,
    };
  });
}

export function taskWriteSummary(call: ToolActivityCall): string | null {
  const value = finishedResult(call, raw => parseTaskWrite(call, raw));
  if (!value) return null;
  return [value.shortId ?? taskRef(value.reference), value.action, value.task?.status && humanize(value.task.status),
    value.outcome ? clip(value.outcome, 65) : value.fields?.length ? plural(value.fields.length, "field") : undefined].filter(Boolean).join(" · ");
}

const STEP_ACTIONS: Record<string, string> = {
  steps_update: "Updated steps", steps_add: "Added steps", steps_set: "Replaced checklist", steps_reorder: "Reordered steps", steps_delete: "Deleted steps",
};
export interface StepWrite {
  action: string;
  ref?: string;
  steps: { title: string; status?: string; output?: string }[];
  counts: { status: string; count: number }[];
  deleted?: number;
}

export function parseStepWrite(call: Pick<ToolActivityCall, "name" | "arguments">, result: unknown): StepWrite | null {
  const name = normalizeToolName(call.name);
  if (!Object.hasOwn(STEP_ACTIONS, name)) return null;
  const args = toolArgs(call.arguments);
  const action = STEP_ACTIONS[name];
  return unwrapToolResult(result, value => {
    const raw = receipt(value);
    const ref = str(raw?.task_id) ?? str(args.task_id);
    if (name === "steps_delete") {
      if (raw?.ok !== true) return null;
      return { action, ref, steps: [], counts: [], deleted: num(raw.deletedCount) ?? num(raw.deleted) };
    }
    const single = asRecord(raw?.step) ?? raw;
    const rows = Array.isArray(raw?.steps) ? raw.steps : Array.isArray(value) ? value : str(single?.id) && str(single?.status) ? [single] : null;
    if (!rows || (!rows.length && name !== "steps_set")) return null;
    const steps = rows.flatMap(row => {
      const step = receipt(row);
      const title = str(step?.title);
      return title && str(step?.status) ? [{ title, status: str(step?.status), output: str(step?.output) }] : [];
    });
    if (steps.length !== rows.length) return null;
    const counts = Object.entries(asRecord(raw?.stepStatusCounts) ?? {}).flatMap(([status, count]) =>
      typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? [{ status, count }] : []);
    return { action: steps.length === 0 ? "Cleared checklist" : action, ref, steps, counts };
  });
}

export function stepWriteSummary(call: ToolActivityCall): string | null {
  const value = finishedResult(call, raw => parseStepWrite(call, raw));
  if (!value) return null;
  const count = value.deleted ?? value.steps.length;
  return [taskRef(value.ref), value.action, count ? plural(count, "step") : undefined,
    value.steps.length === 1 ? clip(value.steps[0].title, 60) : undefined].filter(Boolean).join(" · ");
}
