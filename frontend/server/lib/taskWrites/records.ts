/**
 * Whole-task writes other than PATCH and status: create, soft delete,
 * promote, regenerate, project order, dependency edges and project delete.
 * Private to the task write handler; each audits for the run's actor, with
 * the write.
 */

import type { ImageLabels } from "@/lib/taskImageLabels";
import type { SpecArtifact } from "@/lib/taskSpecArtifacts";
import type { Prisma } from "@prisma/client";
import type { Actor } from "../agentActivity";
import { BROWSER_CHECK_ENTITY_ID } from "../auth/browserCheck";
import { taskFullArgs, type TaskFull } from "../taskShapes";
import { rankCoordinators, resolveCoordinator, type CoordinatorRequest } from "../taskCoordinator";
import { resolveStatusEntry } from "../taskStatusValidation";
import { createTaskRow, updateTaskRow } from "./rows";
import type { WriteScope } from "./scope";
import { stepRow, type CreateStepInput } from "./steps";
import { writeStatus } from "./status";

/** A write the request was valid for but the task's current state refuses (HTTP 409). */
export class TaskWriteConflictError extends Error {}

/** A task in BUG is a person's to resolve; no one else may move or delete it (HTTP 403). */
export class BugLockedError extends Error {}

/** Called with the status read under the row lock. A bot's browser-check session is not a person. */
export function assertBugLock(actor: Actor, from: string, to: string | undefined): void {
  if (from !== "BUG" || to === undefined || to === "BUG") return;
  if (actor.actorType === "user" && actor.actorId !== BROWSER_CHECK_ENTITY_ID) return;
  throw new BugLockedError(
    `This task is in BUG status and is locked for human review. Agents cannot ${to === "DELETED" ? "delete it" : "change its status"}.`,
  );
}

/** Advisory-lock key for TASK-N allocation. */
const SHORT_ID_LOCK = [907, 2] as const;

/**
 * Next "TASK-N", allocated inside the create's transaction (TASK-2207). The
 * transaction-scoped lock serializes concurrent creates until commit, so the
 * next creator reads the committed row and never reuses its number.
 */
export async function allocateTaskShortId(tx: Prisma.TransactionClient): Promise<string> {
  // pg_advisory_xact_lock returns void, which $queryRaw cannot deserialize.
  await tx.$queryRaw`SELECT true AS locked FROM pg_advisory_xact_lock(${SHORT_ID_LOCK[0]}::int, ${SHORT_ID_LOCK[1]}::int)`;
  // The highest number, not the newest row: a create that waited on this lock
  // can carry an earlier createdAt than the one that committed before it.
  const [{ max }] = await tx.$queryRaw<Array<{ max: number | null }>>`
    SELECT max(substring("shortId" FROM 6)::int) AS max FROM "AgentTask" WHERE "shortId" ~ '^TASK-[0-9]+$'`;
  return `TASK-${(max ?? 0) + 1}`;
}

export interface CreateTaskInput {
  /** Normally omitted; a fixed id makes a second create fail instead of adding a copy. */
  id?: string;
  /** Normally omitted: createTask allocates the next TASK-N under a lock. */
  shortId?: string;
  title: string;
  description?: string | null;
  outcome?: string | null;
  imageUrls?: string[];
  /** TASK-2494 role/caption per image, already checked against imageUrls. */
  imageLabels?: ImageLabels;
  /** In their stored spelling (parseTaskFields). */
  labels?: string[];
  status?: string;
  /** Raw request value; checked by the status entry rules (TASK-1368). */
  blockedReason?: unknown;
  /** Raw request values; TASK-2115 WAITING kind and release condition. */
  waitingOn?: unknown;
  waitingReason?: unknown;
  /** Raw request value; TASK-1422 "Where to look" links, required for a bot creating a task in NEEDS_USER. */
  checkLinks?: unknown;
  /** TASK-3558 Playground artifacts that are the task's design spec, already validated. */
  specArtifacts?: SpecArtifact[];
  priority?: string;
  projectId?: string | null;
  agentBotId?: string | null;
  /** Who the request wants to coordinate the card (requestedCoordinator). */
  coordinator?: CoordinatorRequest;
  planned?: boolean;
  position?: number;
  steps?: readonly CreateStepInput[];
  /** The task.created audit's meta; defaults to {title}. */
  createdMeta?: Record<string, unknown>;
}

/** Create a task (and its steps). Audited as task.created; fires afterTaskWrite("create"). */
export async function createTask(s: WriteScope, input: CreateTaskInput): Promise<TaskFull> {
  const status = input.status ?? "QUEUED";
  // A new task's "current" status is its birth state, QUEUED.
  const entry = resolveStatusEntry("QUEUED", status, {
    blockedReason: input.blockedReason, waitingOn: input.waitingOn, waitingReason: input.waitingReason,
    checkLinks: input.checkLinks, requireCheckLinks: s.actor.actorType !== "user",
  });
  if (!entry.ok) throw new TaskWriteConflictError(entry.error);
  // The pick lock comes before the short-ID lock.
  const ranked = input.coordinator && await rankCoordinators(s.tx, input.coordinator, null);
  const coordinator = resolveCoordinator(null, { agentBotId: input.agentBotId ?? null, status }, input.coordinator?.named, ranked);
  if (!coordinator.ok) throw new TaskWriteConflictError(coordinator.error);
  const task = await createTaskRow(s, {
    data: {
      ...(input.id && { id: input.id }),
      shortId: input.shortId ?? await allocateTaskShortId(s.tx),
      title: input.title,
      description: input.description ?? null,
      outcome: input.outcome ?? null,
      imageUrls: input.imageUrls ?? [],
      labels: input.labels ?? [],
      ...(input.imageLabels && Object.keys(input.imageLabels).length > 0
        && { imageLabels: input.imageLabels as unknown as Prisma.InputJsonValue }),
      status: status as Prisma.AgentTaskCreateInput["status"],
      blockedReason: entry.fields.blockedReason ?? null,
      waitingOn: entry.fields.waitingOn ?? null,
      waitingReason: entry.fields.waitingReason ?? null,
      waitingSince: entry.fields.waitingSince ?? null,
      ...(entry.fields.checkLinks && { checkLinks: entry.fields.checkLinks as unknown as Prisma.InputJsonValue }),
      ...(input.specArtifacts && input.specArtifacts.length > 0 && { specArtifacts: input.specArtifacts as unknown as Prisma.InputJsonValue }),
      priority: (input.priority ?? "MEDIUM") as Prisma.AgentTaskCreateInput["priority"],
      projectId: input.projectId ?? null,
      agentBotId: input.agentBotId ?? null,
      ...(coordinator.coordinatorBotId && { coordinatorBotId: coordinator.coordinatorBotId, coordinatorSetAt: new Date() }),
      ...(input.planned !== undefined && { planned: input.planned }),
      position: input.position ?? 0,
      steps: input.steps?.length ? { createMany: { data: input.steps.map(stepRow) } } : undefined,
    },
    include: taskFullArgs.include,
  });
  await s.record({ type: "task.created", taskId: task.id, projectId: task.projectId, meta: input.createdMeta ?? { title: task.title } });
  s.content({ taskId: task.id, projectId: task.projectId, op: "create" });
  return task;
}

/**
 * Soft delete: status DELETED unless already deleted (DELETED clears focus;
 * writeStatus audits the rank it held). Always audited as task.deleted.
 * Returns false when the task does not exist.
 */
export async function softDeleteTask(s: WriteScope, taskId: string): Promise<boolean> {
  const [task] = await s.tx.$queryRaw<Array<{ shortId: string; title: string; projectId: string | null; status: string }>>`
    SELECT "shortId", "title", "projectId", "status"::text AS "status" FROM "AgentTask" WHERE "id" = ${taskId} FOR UPDATE`;
  if (!task) return false;
  assertBugLock(s.actor, task.status, "DELETED");
  if (task.status !== "DELETED") {
    await writeStatus(s, { taskId, data: { status: "DELETED" } });
    s.content({ taskId, projectId: task.projectId, op: "delete" });
  }
  await s.record({
    type: "task.deleted", taskId, projectId: task.projectId,
    meta: { taskId, shortId: task.shortId, title: task.title },
  });
  return true;
}

/** Promote a task to a new project of its own, placed first in it. Audited as task.promoted. */
export async function promoteTask(s: WriteScope, task: { id: string; title: string; description: string | null }) {
  const project = await s.tx.agentProject.create({
    data: {
      name: task.title.slice(0, 100), description: task.description,
      contextPrompt: task.description ?? "", color: "#3b82f6", icon: "layers",
    },
  });
  await updateTaskRow(s, task.id, { projectId: project.id, position: 0 });
  await s.record({ type: "task.promoted", taskId: task.id, projectId: project.id, meta: { projectName: project.name } });
  return project;
}

export interface RegeneratedStep {
  title: string;
  type: string;
}

/** Replace a task's steps and title with a generated plan. Audited as task.regenerated; fires afterTaskWrite("regenerate"). */
export async function regenerateTask(s: WriteScope, taskId: string, title: string, steps: readonly RegeneratedStep[]) {
  await s.tx.agentStep.deleteMany({ where: { taskId } });
  await updateTaskRow(s, taskId, {
    title,
    steps: steps.length > 0 ? { createMany: { data: steps.map(stepRow) } } : undefined,
  });
  const updated = await s.tx.agentTask.findUniqueOrThrow({
    where: { id: taskId },
    include: {
      project: { select: { id: true, name: true, color: true, icon: true } },
      steps: { orderBy: { orderIndex: "asc" } },
    },
  });
  const projectId = updated.project?.id ?? null;
  await s.record({ type: "task.regenerated", taskId, projectId, meta: { newTitle: updated.title, stepCount: updated.steps.length } });
  s.content({ taskId, projectId, op: "regenerate" });
  return updated;
}

/** Add (connect) or remove a dependency edge; returns the full task. Both ends' views change. */
export async function setTaskDependency(s: WriteScope, taskId: string, depId: string, connected: boolean): Promise<TaskFull> {
  // TASK-1534: lock the task so the edge's before-state is the one this write changes.
  await s.tx.$queryRaw`SELECT id FROM "AgentTask" WHERE id = ${taskId} FOR UPDATE`;
  const had = Boolean(await s.tx.agentTask.findFirst({ where: { id: taskId, dependsOn: { some: { id: depId } } }, select: { id: true } }));
  await updateTaskRow(s, taskId, { dependsOn: connected ? { connect: { id: depId } } : { disconnect: { id: depId } } });
  s.touch(depId);
  const task = await s.tx.agentTask.findUniqueOrThrow({ where: { id: taskId }, include: taskFullArgs.include });
  if (had !== connected) {
    const dep = await s.tx.agentTask.findUnique({ where: { id: depId }, select: { shortId: true } });
    const ref = dep?.shortId ?? depId;
    await s.record({
      type: "task.updated", taskId, projectId: task.projectId,
      meta: { changes: [{ field: "dependsOn", added: connected ? [ref] : [], removed: connected ? [] : [ref] }] },
    });
  }
  return task;
}

/** Delete a project; its tasks stay, unassigned (the foreign key sets projectId null), and are touched. */
export async function deleteProject(s: WriteScope, projectId: string): Promise<void> {
  // Lock the project before listing its tasks. A task that references it holds
  // the foreign key's share lock, so this waits for any create or move into the
  // project in flight and blocks new ones; the list is then every task the
  // deletion unassigns.
  await s.tx.$queryRaw`SELECT id FROM "AgentProject" WHERE id = ${projectId} FOR UPDATE`;
  const tasks = await s.tx.agentTask.findMany({ where: { projectId }, select: { id: true } });
  await s.tx.agentProject.delete({ where: { id: projectId } });
  s.touch(...tasks.map((t) => t.id));
}
