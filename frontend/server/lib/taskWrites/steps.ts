/**
 * Step writes, private to the task write handler. A step belongs to its task's
 * view, so every step write touches the task; none fires the afterTaskWrite
 * hooks (steps are not embedded content). Each audits for the run's actor,
 * with the write.
 */

import type { Prisma } from "@prisma/client";
import type { WriteScope } from "./scope";

export interface CreateStepInput {
  title: string;
  type?: string;
  status?: string;
  output?: string;
  filePath?: string;
  startedAt?: Date | null;
  completedAt?: Date | null;
}

export interface UpdateStepInput {
  title?: unknown;
  status?: unknown;
  type?: unknown;
  output?: unknown;
  filePath?: unknown;
  startedAt?: unknown;
  completedAt?: unknown;
}

export interface BulkStepUpdate extends UpdateStepInput {
  stepId: string;
}

/** The row for a new step at `orderIndex`: one mapping for every step insert (task create, add, replace, regenerate). */
export function stepRow(step: CreateStepInput, orderIndex: number): Prisma.AgentStepCreateManyTaskInput {
  return {
    orderIndex,
    title: step.title,
    type: (step.type ?? "PLAN") as Prisma.AgentStepCreateManyTaskInput["type"],
    status: (step.status ?? "PENDING") as Prisma.AgentStepCreateManyTaskInput["status"],
    output: step.output ?? null,
    filePath: step.filePath ?? null,
    ...(step.startedAt !== undefined && { startedAt: step.startedAt }),
    ...(step.completedAt !== undefined && { completedAt: step.completedAt }),
  };
}

/** A step patch's provided fields as column writes (undefined = leave alone). */
function stepFieldData(fields: UpdateStepInput): Prisma.AgentStepUpdateManyMutationInput {
  const date = (value: unknown) => (value ? new Date(value as string) : null);
  return {
    ...(fields.title !== undefined && { title: fields.title as string }),
    ...(fields.status !== undefined && { status: fields.status as Prisma.AgentStepUpdateManyMutationInput["status"] }),
    ...(fields.type !== undefined && { type: fields.type as Prisma.AgentStepUpdateManyMutationInput["type"] }),
    ...(fields.output !== undefined && { output: fields.output as string | null }),
    ...(fields.filePath !== undefined && { filePath: fields.filePath as string | null }),
    ...(fields.startedAt !== undefined && { startedAt: date(fields.startedAt) }),
    ...(fields.completedAt !== undefined && { completedAt: date(fields.completedAt) }),
  };
}

/** Step fields other than status whose edits are recorded (by name) as step.updated. */
const STEP_EDIT_FIELDS = ["title", "type", "output", "filePath"] as const;
type StepBefore = { status: string; title: string; type: string; output: string | null; filePath: string | null };

async function taskProjectId(s: WriteScope, taskId: string): Promise<string | null> {
  return (await s.tx.agentTask.findUnique({ where: { id: taskId }, select: { projectId: true } }))?.projectId ?? null;
}

function orderedSteps(s: WriteScope, taskId: string) {
  return s.tx.agentStep.findMany({ where: { taskId }, orderBy: { orderIndex: "asc" } });
}

/** Append steps after the task's last one. */
export async function createSteps(s: WriteScope, taskId: string, steps: readonly CreateStepInput[]) {
  const last = await s.tx.agentStep.findFirst({ where: { taskId }, orderBy: { orderIndex: "desc" }, select: { orderIndex: true } });
  const start = (last?.orderIndex ?? -1) + 1;
  const created = [];
  for (const [i, step] of steps.entries()) {
    created.push(await s.tx.agentStep.create({ data: { taskId, ...stepRow(step, start + i) } }));
  }
  s.touch(taskId);
  // TASK-1534: one compact event per append (ids and a count; titles live on the steps).
  if (created.length > 0) {
    await s.record({
      type: "step.created", taskId, projectId: await taskProjectId(s, taskId),
      meta: { count: created.length, stepIds: created.map((step) => step.id) },
    });
  }
  return created;
}

/**
 * Patch one step of `taskId`; null, with nothing written, when the step is
 * missing or belongs to another task (TASK-1129). Audits step.status_changed
 * when its status changed.
 */
export async function updateStep(s: WriteScope, taskId: string, stepId: string, fields: UpdateStepInput) {
  // TASK-1534: lock the step before reading its before-state, so a concurrent
  // edit waits and is compared against what this write actually replaced.
  const [before] = await s.tx.$queryRaw<Array<StepBefore>>`
    SELECT "status"::text AS "status", "title", "type"::text AS "type", "output", "filePath"
    FROM "AgentStep" WHERE "id" = ${stepId} AND "taskId" = ${taskId} FOR UPDATE`;
  if (!before) return null;
  const step = await s.tx.agentStep.update({ where: { id: stepId }, data: stepFieldData(fields) });
  s.touch(step.taskId);
  // TASK-1534: which other step fields actually changed, by name only (never the text).
  const edited = STEP_EDIT_FIELDS.filter((f) => fields[f] !== undefined && before[f] !== step[f]);
  if (fields.status !== undefined && before.status !== step.status) {
    await s.record({
      type: "step.status_changed", taskId: step.taskId, projectId: await taskProjectId(s, step.taskId),
      meta: { stepId, title: step.title, from: before.status, to: step.status, ...(edited.length > 0 && { fields: edited }) },
    });
  } else if (edited.length > 0) {
    await s.record({
      type: "step.updated", taskId: step.taskId, projectId: await taskProjectId(s, step.taskId),
      // ID and field names only: titles are free-form and unbounded.
      meta: { stepId, fields: edited },
    });
  }
  return step;
}

/**
 * Delete one step of `taskId`; null, with nothing written, when it is missing
 * or belongs to another task (TASK-1129). Audited as step.deleted.
 */
export async function deleteStep(s: WriteScope, taskId: string, stepId: string) {
  const step = await s.tx.agentStep.findFirst({ where: { id: stepId, taskId }, select: { id: true, title: true, status: true, taskId: true } });
  if (!step) return null;
  await s.tx.agentStep.delete({ where: { id: stepId } });
  s.touch(step.taskId);
  await s.record({
    type: "step.deleted", taskId, projectId: await taskProjectId(s, step.taskId),
    meta: { stepId: step.id, title: step.title, status: step.status },
  });
  return step;
}

/**
 * Delete the listed steps that belong to `taskId` (others are ignored).
 * Returns the rows deleted; audited as one batch step.deleted.
 */
export async function deleteSteps(s: WriteScope, taskId: string, stepIds: readonly string[]) {
  const existing = await s.tx.agentStep.findMany({
    where: { id: { in: [...stepIds] }, taskId },
    select: { id: true, title: true, status: true },
  });
  if (existing.length > 0) {
    await s.tx.agentStep.deleteMany({ where: { id: { in: existing.map((step) => step.id) }, taskId } });
  }
  s.touch(taskId);
  await s.record({
    type: "step.deleted", taskId, projectId: await taskProjectId(s, taskId),
    meta: { batch: true, count: existing.length, stepIds: existing.map((step) => step.id) },
  });
  return existing;
}

/**
 * Patch each listed step of `taskId` (an id of another task is a no-op).
 * Returns the task's steps in order; content edits have per-row attribution,
 * followed by one compact batch status summary.
 */
export async function updateSteps(s: WriteScope, taskId: string, updates: readonly BulkStepUpdate[]) {
  const valid = updates.filter((u) => typeof u.stepId === "string" && u.stepId);
  const written: string[] = [];
  for (const update of valid) {
    if (await updateStep(s, taskId, update.stepId, update)) written.push(update.stepId);
  }
  s.touch(taskId);
  await s.record({
    type: "step.status_changed", taskId, projectId: await taskProjectId(s, taskId),
    meta: { batch: true, count: updates.length, stepIds: [...new Set(written)] },
  });
  return orderedSteps(s, taskId);
}

/** Replace all of a task's steps, reindexed from 0. Returns them in order; audited as step.replaced_all. */
export async function replaceSteps(s: WriteScope, taskId: string, steps: readonly CreateStepInput[]) {
  await s.tx.agentStep.deleteMany({ where: { taskId } });
  if (steps.length > 0) {
    await s.tx.agentStep.createMany({ data: steps.map((step, i) => ({ taskId, ...stepRow(step, i) })) });
  }
  s.touch(taskId);
  const written = await orderedSteps(s, taskId);
  await s.record({ type: "step.replaced_all", taskId, projectId: await taskProjectId(s, taskId), meta: { count: written.length } });
  return written;
}

/**
 * Give the listed steps of `taskId` orderIndex 0..n in the order given. An id
 * of another task is a no-op; unlisted steps keep their index.
 */
export async function reorderSteps(s: WriteScope, taskId: string, orderedStepIds: readonly string[]): Promise<void> {
  for (const [index, stepId] of orderedStepIds.entries()) {
    await s.tx.agentStep.updateMany({ where: { id: stepId, taskId }, data: { orderIndex: index } });
  }
  s.touch(taskId);
}
