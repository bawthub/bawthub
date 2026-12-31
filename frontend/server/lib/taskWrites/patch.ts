/**
 * The PATCH /tasks/:id write, private to the task write handler. Everything
 * the PATCH decides from the task's state is decided here, under the row
 * lock, and audited for the run's actor with the write: the route's checks
 * against its pre-read are fast 400s; a concurrent writer that moved the task
 * since makes this a 409 (TaskWriteConflictError, FocusConflictError).
 */

import type { Prisma } from "@prisma/client";
import { clearsFocus, type FocusOp } from "@/lib/taskFocus";
import { archiveStatusError } from "@/lib/taskArchive";
import { applyImageUrlsEdit, type ImageUrlsEdit } from "../taskImageEdits";
import { applyImageLabelsEdit, readImageLabels, type ImageLabelsEdit } from "@/lib/taskImageLabels";
import { applyLabelEdit } from "@/lib/taskLabels";
import { applySpecArtifactsEdit, readSpecArtifacts, type SpecArtifact, type SpecArtifactsEdit } from "@/lib/taskSpecArtifacts";
import { taskFullArgs, type TaskFull } from "../taskShapes";
import { resolveStatusEntry } from "../taskStatusValidation";
import { rankCoordinators, resolveCoordinator, type CoordinatorRequest } from "../taskCoordinator";
import { archiveMeta, archivesOnClose, writeArchivedAt, type ArchiveChange } from "./archive";
import { applyFocusOp, FocusConflictError, lockFocus, lockedFocusOrder } from "./focus";
import { assertBugLock, TaskWriteConflictError } from "./records";
import type { ExpectedTask, TaskFields } from "../taskFields";
import { updateTaskRow, writeCoordinator, writePositions } from "./rows";
import type { ScopedActivity, WriteScope } from "./scope";
import { statusExitAudits } from "./status";
import { taskFieldChanges, TEXT_FIELDS, VALUE_FIELDS, type ChangeSnapshot } from "./changes";
import { keepReplacedText, replacedText } from "./textRevisions";

export interface PatchTaskInput {
  taskId: string;
  /** The fields to change (undefined = not provided), checked by parseTaskFields. */
  fields: TaskFields & {
    status?: string;
    /** Raw request value; checked by the status entry rules against the locked row. */
    blockedReason?: unknown;
    /** Raw request values (TASK-2115); checked by the status entry rules against the locked row. */
    waitingOn?: unknown;
    waitingReason?: unknown;
    /** Raw request value (TASK-1422); checked by the status entry rules against the locked row. */
    checkLinks?: unknown;
  };
  /** What the caller decided from; the locked row must still match it. */
  expected?: ExpectedTask;
  /** The bot starting the card (startingBot): its owner, only if the locked row is still unowned. */
  ownerFallback?: { botId: string; modelId: string | null };
  /** Who the request wants to coordinate the card (requestedCoordinator). */
  coordinator?: CoordinatorRequest;
  /** Auto-resolved model when the bot changed and modelId was not supplied. */
  autoModelId?: string | null;
  /** Normalized dependency ids to `set`, or undefined to leave unchanged. */
  dependsOnIds?: string[];
  /** Requested absolute position in the task's project, or undefined. */
  position?: number;
  /** TASK-1380 focus change; anchorId already resolved to a task id. */
  focus?: FocusOp;
  /** TASK-1380 archive (true) or unarchive (false). */
  archived?: boolean;
  /** TASK-1526 image adds/removes, applied to the locked list (never with fields.imageUrls). */
  imageEdit?: ImageUrlsEdit;
  /** TASK-2494 image role/caption changes, applied to the locked labels. */
  labelEdit?: ImageLabelsEdit;
  /** TASK-3558 spec artifacts: a validated replacement list, or adds/removes applied to the locked list. */
  specArtifacts?: SpecArtifact[];
  specArtifactsEdit?: SpecArtifactsEdit;
}

export interface PatchTaskResult {
  task: TaskFull;
  /** The status the task held before this write, under the lock. */
  fromStatus: string;
  /** The project the task was in before this write. */
  fromProjectId: string | null;
  /** The assignee before this write, under the lock (TASK-2898 handoff). */
  fromAgentBotId: string | null;
  /** The design specs and "Where to look" links before this write, under the lock (TASK-4547). */
  fromSpecArtifacts: unknown;
  fromCheckLinks: unknown;
}

interface LockedTask {
  status: string;
  agentBotId: string | null;
  coordinatorBotId: string | null;
  projectId: string | null;
  position: number;
  focusRank: number | null;
  archivedAt: Date | null;
  checkLinks: unknown;
  specArtifacts: unknown;
  imageUrls: string[];
  imageLabels: unknown;
  labels: string[];
  title: string;
  description: string | null;
  outcome: string | null;
  response: string | null;
  priority: string;
  modelId: string | null;
  planned: boolean;
  blockedReason: string | null;
  waitingOn: string | null;
  waitingReason: string | null;
}

/** Status-entry fields: a status change already records them on task.status_changed. */
const STATUS_ENTRY_FIELDS = new Set(["blockedReason", "waitingOn", "waitingReason"]);

export async function patchTask(s: WriteScope, input: PatchTaskInput): Promise<PatchTaskResult> {
  const { taskId, fields, autoModelId, dependsOnIds, position, focus, archived, imageEdit, labelEdit, specArtifactsEdit } = input;
  const { tx } = s;
  // TASK-1380: the focus lock comes before any row lock (focus.ts).
  if (focus) await lockFocus(tx);
  // TASK-4811: so does the coordinator pick lock.
  const ranked = input.coordinator && await rankCoordinators(tx, input.coordinator, taskId);
  const [locked] = await tx.$queryRaw<LockedTask[]>`
    SELECT "status"::text AS "status", "agentBotId", "coordinatorBotId", "projectId", "position", "focusRank", "archivedAt", "checkLinks", "specArtifacts", "imageUrls", "imageLabels", "labels",
      "title", "description", "outcome", "response", "priority"::text AS "priority", "modelId", "planned",
      "blockedReason", "waitingOn"::text AS "waitingOn", "waitingReason"
    FROM "AgentTask" WHERE "id" = ${taskId} FOR UPDATE`;
  if (!locked) throw new TaskWriteConflictError("Task no longer exists");
  for (const field of ["status", "coordinatorBotId"] as const) {
    const expected = input.expected?.[field];
    if (expected !== undefined && expected !== locked[field]) {
      throw new TaskWriteConflictError(`The task changed: ${field} is ${locked[field] ?? "empty"}, not ${expected ?? "empty"}`);
    }
  }

  const status = fields.status;
  assertBugLock(s.actor, locked.status, status);
  const resultingStatus = status ?? locked.status;
  const fallback = fields.agentBotId === undefined && !locked.agentBotId ? input.ownerFallback : undefined;
  const agentBotId = fields.agentBotId !== undefined ? fields.agentBotId : fallback?.botId;
  const resultingOwner = agentBotId !== undefined ? agentBotId : locked.agentBotId;
  if ((status === "REVIEW" || status === "NEEDS_USER") && status !== locked.status && !resultingOwner) {
    throw new TaskWriteConflictError(`Cannot move task to ${status} without an assigned bot.`);
  }
  const coordinator = resolveCoordinator(
    locked.coordinatorBotId, { agentBotId: resultingOwner, status: resultingStatus }, input.coordinator?.named, ranked,
  );
  if (!coordinator.ok) throw new TaskWriteConflictError(coordinator.error);
  const entry = resolveStatusEntry(locked.status, status, {
    blockedReason: fields.blockedReason, waitingOn: fields.waitingOn, waitingReason: fields.waitingReason,
    checkLinks: fields.checkLinks, currentCheckLinks: locked.checkLinks,
    requireCheckLinks: s.actor.actorType !== "user",
  });
  if (!entry.ok) throw new TaskWriteConflictError(`${entry.error} (task status changed to ${locked.status})`);
  if (focus?.on && clearsFocus(resultingStatus)) {
    const order = (await lockedFocusOrder(tx)).map((r) => r.id);
    throw new FocusConflictError(`A ${resultingStatus} task cannot be focused`, order);
  }
  // Archive only a task that ends this write archivable; re-archiving keeps
  // the first archivedAt; unarchiving an unarchived task is a no-op. A
  // reopening status clears archivedAt itself (statusExitAudits records it).
  let archiveReason: Extract<ArchiveChange["reason"], "archive" | "unarchive" | "close"> | null = null;
  if (archivesOnClose({ actorType: s.actor.actorType, actorId: s.actor.actorId, from: locked.status, to: status, archivedAt: locked.archivedAt, archived })) {
    archiveReason = "close";
  } else if (archived) {
    const error = archiveStatusError(resultingStatus);
    if (error) throw new TaskWriteConflictError(error);
    if (locked.archivedAt === null) archiveReason = "archive";
  } else if (archived === false && locked.archivedAt !== null) {
    archiveReason = "unarchive";
  }

  const oldDeps = dependsOnIds === undefined ? [] : (await tx.agentTask.findUniqueOrThrow({
    where: { id: taskId }, select: { dependsOn: { select: { id: true } } },
  })).dependsOn.map((d) => d.id);
  const { checkLinks, ...entryFields } = entry.fields;
  // Applied to the list read under the lock, so a concurrent edit is kept.
  const editedImageUrls = imageEdit ? applyImageUrlsEdit(locked.imageUrls, imageEdit) : null;
  // TASK-2494: labels follow the final list (a removed image loses its label).
  const finalImageUrls = editedImageUrls
    ?? fields.imageUrls ?? locked.imageUrls;
  const labelResult = applyImageLabelsEdit(readImageLabels(locked.imageLabels), finalImageUrls, labelEdit);
  if (labelResult.missing.length > 0) {
    throw new TaskWriteConflictError(`Not an image on this task: ${labelResult.missing.join(", ")}`);
  }
  const labels = (fields.labelsAdd || fields.labelsRemove)
    && applyLabelEdit(locked.labels, { add: fields.labelsAdd ?? [], remove: fields.labelsRemove ?? [] });
  // TASK-3558: adds/removes apply to the locked list, so concurrent edits all land.
  let specArtifacts = input.specArtifacts;
  if (specArtifactsEdit) {
    const edited = applySpecArtifactsEdit(readSpecArtifacts(locked.specArtifacts), specArtifactsEdit);
    if (!edited.ok) throw new TaskWriteConflictError(edited.error);
    specArtifacts = edited.value ?? undefined;
  }
  const data: Prisma.AgentTaskUncheckedUpdateInput = {
    ...entryFields,
    ...(checkLinks && { checkLinks: checkLinks as unknown as Prisma.InputJsonValue }),
    ...(specArtifacts && { specArtifacts: specArtifacts as unknown as Prisma.InputJsonValue }),
    ...(fields.title !== undefined && { title: fields.title }),
    ...(fields.description !== undefined && { description: fields.description }),
    ...(fields.outcome !== undefined && { outcome: fields.outcome }),
    ...(fields.imageUrls !== undefined && { imageUrls: fields.imageUrls }),
    ...(editedImageUrls && { imageUrls: editedImageUrls }),
    ...(labelResult.labels && { imageLabels: labelResult.labels as unknown as Prisma.InputJsonValue }),
    ...(labels && { labels }),
    ...(status !== undefined && { status: status as Prisma.AgentTaskUncheckedUpdateInput["status"] }),
    ...(fields.priority !== undefined && { priority: fields.priority }),
    ...(fields.response !== undefined && { response: fields.response }),
    ...(fields.modelId !== undefined && { modelId: fields.modelId }),
    ...(fields.modelId === undefined && autoModelId !== undefined && { modelId: autoModelId }),
    ...(fields.modelId === undefined && fallback && { modelId: fallback.modelId }),
    ...(fields.projectId !== undefined && { projectId: fields.projectId }),
    ...(agentBotId !== undefined && { agentBotId }),
    ...(fields.planned !== undefined && { planned: fields.planned }),
    ...(dependsOnIds !== undefined && { dependsOn: { set: dependsOnIds.map((id) => ({ id })) } }),
  };
  // A focus-only PATCH leaves data empty; Prisma then writes nothing, so
  // updatedAt stays put (taskFocus.pg.test.ts holds that).
  await updateTaskRow(s, taskId, data);
  const coordinatorBotId = coordinator.coordinatorBotId;
  if (coordinatorBotId !== undefined) await writeCoordinator(s, taskId, coordinatorBotId);
  // Edges changed on both ends: the dependencies dropped and the ones added.
  s.touch(...oldDeps, ...(dependsOnIds ?? []));

  await placeInProject(s, taskId, locked, fields.projectId, position);

  // A focus op audits every task it shifted, in place order, first.
  if (focus) await applyFocusOp(s, taskId, focus);
  if (archiveReason) await writeArchivedAt(tx, taskId, archiveReason !== "unarchive");
  const task = await tx.agentTask.findUniqueOrThrow({ where: { id: taskId }, include: taskFullArgs.include });

  const audits: ScopedActivity[] = [];
  if (status !== undefined && status !== locked.status) {
    audits.push({
      type: "task.status_changed", taskId, projectId: task.projectId,
      meta: { from: locked.status, to: status, ...(task.blockedReason ? { blockedReason: task.blockedReason } : {}),
        ...(task.waitingOn ? { waitingOn: task.waitingOn, waitingReason: task.waitingReason } : {}) },
    });
  }
  if (agentBotId !== undefined && agentBotId !== locked.agentBotId) {
    audits.push({ type: "task.assigned", taskId, projectId: task.projectId, meta: { botId: agentBotId, from: locked.agentBotId } });
  }
  // TASK-1534: every other field that actually changed, compactly, on one event.
  const changes = await fieldChanges(tx, locked, task, coordinatorBotId === undefined ? data : { ...data, coordinatorBotId }, {
    statusChanged: status !== undefined && status !== locked.status,
    position, oldDeps, dependsOnIds,
  });
  if (changes.length > 0) {
    audits.push({ type: "task.updated", taskId, projectId: task.projectId, meta: { changes } });
  }
  // An explicit archive change is audited as itself, not as the status's.
  if (status !== undefined) {
    audits.push(...statusExitAudits(taskId, { ...locked, archivedAt: archiveReason ? null : locked.archivedAt, projectId: task.projectId }, status));
  }
  if (archiveReason) {
    audits.push({
      type: "task.archive_changed", taskId, projectId: task.projectId,
      meta: archiveMeta({ from: locked.archivedAt, to: task.archivedAt, reason: archiveReason }, task.status),
    });
  }
  await s.record(...audits);
  // TASK-2604: an overwritten response or description stays restorable.
  await keepReplacedText(tx, taskId, s.actor, replacedText(locked, data));
  s.content({ taskId, projectId: task.projectId, op: "update" });
  s.moved({
    taskId, before: { status: locked.status, botId: locked.agentBotId },
    after: { status: task.status, botId: task.agentBotId },
  });
  return {
    task, fromStatus: locked.status, fromProjectId: locked.projectId, fromAgentBotId: locked.agentBotId,
    fromSpecArtifacts: locked.specArtifacts, fromCheckLinks: locked.checkLinks,
  };
}

/** The compact field changes this write made, compared against the locked row. */
async function fieldChanges(
  tx: Prisma.TransactionClient,
  locked: LockedTask,
  task: TaskFull,
  data: Prisma.AgentTaskUncheckedUpdateInput,
  opts: { statusChanged: boolean; position: number | undefined; oldDeps: string[]; dependsOnIds: string[] | undefined },
) {
  const after: ChangeSnapshot = {};
  const row = task as unknown as Record<string, unknown>;
  for (const field of [...VALUE_FIELDS, ...TEXT_FIELDS]) {
    if (!(field in data)) continue;
    if (opts.statusChanged && STATUS_ENTRY_FIELDS.has(field)) continue;
    after[field] = row[field];
  }
  if ("imageUrls" in data) after.imageUrls = task.imageUrls;
  if ("imageLabels" in data) after.imageLabels = task.imageLabels;
  if ("labels" in data) after.labels = task.labels;
  const projectMoved = "projectId" in data && data.projectId !== locked.projectId;
  if (opts.position !== undefined && !projectMoved) after.position = task.position;

  let deps: { added: string[]; removed: string[] } | undefined;
  if (opts.dependsOnIds !== undefined) {
    const old = new Set(opts.oldDeps);
    const next = new Set(opts.dependsOnIds);
    const addedIds = [...next].filter((id) => !old.has(id));
    const removedIds = [...old].filter((id) => !next.has(id));
    if (addedIds.length || removedIds.length) {
      const rows = await tx.agentTask.findMany({ where: { id: { in: [...addedIds, ...removedIds] } }, select: { id: true, shortId: true } });
      const short = new Map(rows.map((r) => [r.id, r.shortId]));
      const toShort = (id: string) => short.get(id) ?? id;
      deps = { added: addedIds.map(toShort), removed: removedIds.map(toShort) };
    }
  }
  return taskFieldChanges(locked as unknown as ChangeSnapshot, after, deps);
}

/**
 * Re-index positions after a project move or an explicit position: the source
 * project closes its gap, the target project takes the task at `position`
 * (default: its old place in the same project, the end of a new one).
 */
async function placeInProject(
  s: WriteScope,
  taskId: string,
  locked: LockedTask,
  newProjectId: string | null | undefined,
  position: number | undefined,
): Promise<void> {
  const targetProjectId = newProjectId !== undefined ? newProjectId : locked.projectId;
  const hasProjectChange = targetProjectId !== locked.projectId;
  const siblingsOf = (projectId: string, exclude?: string) => s.tx.agentTask.findMany({
    where: { projectId, ...(exclude && { NOT: { id: exclude } }) },
    orderBy: [{ position: "asc" }, { createdAt: "desc" }],
    select: { id: true },
  });

  if (hasProjectChange && locked.projectId) {
    await writePositions(s, (await siblingsOf(locked.projectId)).map((t) => t.id));
  }
  if (targetProjectId) {
    if (!hasProjectChange && position === undefined) return;
    const orderedIds = (await siblingsOf(targetProjectId, taskId)).map((t) => t.id);
    const insertAt = position === undefined ? orderedIds.length : Math.max(0, Math.min(position, orderedIds.length));
    orderedIds.splice(insertAt, 0, taskId);
    await writePositions(s, orderedIds);
  } else if (hasProjectChange || position !== undefined) {
    await writePositions(s, [taskId]);
  }
}
