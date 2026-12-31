/** Task CRUD and step routes, registered in-place by the task router. */
import type { Context, Hono } from "hono";
import type { Prisma } from "@prisma/client";
import { resolveActor } from "../lib/agentActivity";
import { resolveTaskId } from "../lib/taskLookup";
import { prisma } from "../lib/prisma";
import * as taskStore from "../lib/taskStore";
import { normalizeLabel } from "@/lib/taskLabels";
import { parseImageUrlsEdit } from "../lib/taskImageEdits";
import { parseSpecArtifacts, parseSpecArtifactsEdit, type SpecArtifact } from "@/lib/taskSpecArtifacts";
import { applyImageLabelsEdit, parseImageLabelsEdit } from "@/lib/taskImageLabels";
import {
  normalizeDependencyIds,
  ensureDependencyTargetsExist,
  hasDependencyCycle,
} from "../lib/dependencyUtils";
import { getBotDefaultModel } from "../lib/botInfo";
import { reconcileTaskDispatchDelivery } from "../lib/taskDispatchDelivery";
import {
  validateStepInputs,
  validateStepBatchUpdates,
  validateStepPatch,
  type ValidatedStepInput,
} from "../lib/taskStepValidation";
import type { AppEnv } from "../lib/env";
import { parseExpectedTask, parseTaskFields } from "../lib/taskFields";
import { requestedCoordinator } from "../lib/taskCoordinator";
import { normalizeTaskStatus, resolveStatusEntry, startingBot } from "../lib/taskStatusValidation";
import { parseFocusInput, type FocusOp } from "@/lib/taskFocus";
import { archiveStatusError, parseArchivedInput } from "@/lib/taskArchive";
import { publicErrorText } from "../lib/publicError";
import { BugLockedError, FocusConflictError, TaskUpdateHandler, TaskWriteConflictError, type PatchTaskResult } from "../lib/taskWrites/handler";
import { requestUser } from "../lib/identity/requestUser";
import { botTurnUser } from "../lib/identity/serviceCaller";
import { recordSpecApprovals } from "../lib/playgroundTasks";
import {
  handoffAfterAssignment, markAssignment, markClaimedByAssignee, parseHold, type HandoffResult,
} from "../lib/taskHandoff";

/** The answer to a write the task rules refused, with their reason; any other error is thrown on. */
function refusedWrite(c: Context<AppEnv>, err: unknown): Response {
  if (err instanceof FocusConflictError) return c.json({ error: err.message, focused: err.focused }, 409);
  if (err instanceof BugLockedError) return c.json({ error: err.message }, 403);
  if (err instanceof TaskWriteConflictError) return c.json({ error: err.message }, 409);
  throw err;
}

export function registerTaskRecordRoutes(taskRoutes: Hono<AppEnv>): void {
  // ═══════════════════════════════════════════════════════════════════════
  // TASK CRUD
  // ═══════════════════════════════════════════════════════════════════════

  // GET /api/tasks/tasks
  taskRoutes.get("/api/tasks/tasks", async (c) => {
    // Preserve the legacy empty-query-as-omitted behavior; JSON empty is invalid.
    const validation = normalizeTaskStatus(c.req.query("status") || undefined);
    if (!validation.ok) return c.json({ error: validation.error }, 400);
    const status = validation.value;
    const projectId = c.req.query("projectId");
    const agentBotId = c.req.query("agentBotId");
    const q = c.req.query("q")?.trim() || null;
    const label = normalizeLabel(c.req.query("label") ?? "") || null;
    // TASK-1380: focused=true lists the focus order (default sort=focus);
    // focused=false lists unfocused tasks.
    const focusedParam = c.req.query("focused");
    if (focusedParam !== undefined && focusedParam !== "true" && focusedParam !== "false") {
      return c.json({ error: "focused must be true or false" }, 400);
    }
    // TASK-1380: archived=true lists archived tasks, archived=false the rest;
    // without it the list includes both.
    const archivedParam = c.req.query("archived");
    if (archivedParam !== undefined && archivedParam !== "true" && archivedParam !== "false") {
      return c.json({ error: "archived must be true or false" }, 400);
    }
    // An unknown sort falls back to the default, as before. relevance
    // (TASK-1592) ranks text matches, so it needs q; without q it falls back.
    const sortParam = c.req.query("sort");
    const sort: "position" | "updated" | "focus" | "relevance" =
      sortParam === "position" || sortParam === "updated" || sortParam === "focus"
        || (sortParam === "relevance" && q)
        ? sortParam
        : focusedParam === "true"
          ? "focus"
          : projectId
            ? "position"
            : "updated";
    const limit = Number(c.req.query("limit") || "50");
    const offset = Number(c.req.query("offset") || "0");
    if (!Number.isSafeInteger(limit) || limit < 0 || !Number.isSafeInteger(offset) || offset < 0) {
      return c.json({ error: "limit and offset must be non-negative integers" }, 400);
    }
    const sinceParam = parseInt(c.req.query("since") || "", 10);
    const since = Number.isFinite(sinceParam) ? sinceParam : null;

    const where: Record<string, unknown> = {};
    if (status) {
      where.status = status;
    } else {
      where.status = { not: "DELETED" };
    }
    if (projectId === "none") {
      where.projectId = null;
    } else if (projectId) {
      where.projectId = projectId;
    }
    if (agentBotId) where.agentBotId = agentBotId;
    if (since !== null) where.updatedAt = { gte: new Date(since * 1000) };
    if (focusedParam !== undefined) where.focusRank = focusedParam === "true" ? { not: null } : null;
    if (archivedParam !== undefined) where.archivedAt = archivedParam === "true" ? { not: null } : null;

    const search = q ? await taskStore.taskSearchWhere(q) : null;
    if (search) Object.assign(where, search.where);
    if (label) where.AND = [{ labels: { has: label } }];

    const orderBy: Prisma.AgentTaskOrderByWithRelationInput[] =
      sort === "position"
        ? [{ position: "asc" }, { createdAt: "desc" }]
        : sort === "focus"
          ? [{ focusRank: { sort: "asc", nulls: "last" } }, { focusedAt: "asc" }, { id: "asc" }]
          : [{ updatedAt: "desc" }];

    const { tasks, total } = sort === "relevance" && search
      ? await taskStore.listTasksByRelevance({
        where: where as Prisma.AgentTaskWhereInput,
        query: search.text,
        take: limit,
        skip: offset,
      })
      : await taskStore.listTasksWithTotal({
        where: where as Prisma.AgentTaskWhereInput,
        orderBy,
        take: limit,
        skip: offset,
      });

    const tasksWithUrls = tasks.map((t) => ({
      ...t,
      url: `/tasks/tasks/${t.shortId}`,
    }));
    // focusFilter, archiveFilter and labelFilter echo the filters this server
    // applied (null = none), always present, so a client can tell it from an
    // older server that silently ignores one (even on an empty list).
    const focusFilter = focusedParam === undefined ? null : focusedParam === "true";
    const archiveFilter = archivedParam === undefined ? null : archivedParam === "true";
    return c.json({ tasks: tasksWithUrls, total, focusFilter, archiveFilter, labelFilter: label });
  });

  // POST /api/tasks/tasks
  taskRoutes.post("/api/tasks/tasks", async (c) => {
    const body = await c.req.json();
    const fields = parseTaskFields(body, "create");
    if (!fields.ok) return c.json({ error: fields.error }, 400);
    const { title = "", description, outcome, imageUrls = [], priority, projectId } = fields.value;
    const { status: rawStatus, steps, blockedReason: rawBlockedReason, waitingOn: rawWaitingOn, waitingReason: rawWaitingReason, checkLinks: rawCheckLinks } = body;
    const createActor = resolveActor(c);
    // TASK-2898: assignment hands the card over unless the assigner holds it.
    const holdInput = parseHold(body.hold);
    if (!holdInput.ok) return c.json({ error: holdInput.error }, 400);
    // TASK-2494: optional role/caption for the images the task is created with.
    const labelEdit = parseImageLabelsEdit({ imageLabelsSet: body.imageLabelsSet });
    if (!labelEdit.ok) return c.json({ error: labelEdit.error }, 400);
    const createdLabels = applyImageLabelsEdit({}, imageUrls, labelEdit.value);
    // TASK-3558: Playground artifacts that are the task's design spec.
    let specArtifacts: SpecArtifact[] | undefined;
    if (body.specArtifacts !== undefined) {
      const parsed = parseSpecArtifacts(body.specArtifacts);
      if (!parsed.ok) return c.json({ error: parsed.error }, 400);
      specArtifacts = parsed.value;
    }
    if (createdLabels.missing.length > 0) {
      return c.json({ error: `imageLabelsSet names images not in imageUrls: ${createdLabels.missing.join(", ")}` }, 400);
    }

    const statusValidation = normalizeTaskStatus(rawStatus);
    if (!statusValidation.ok) return c.json({ error: statusValidation.error }, 400);
    const status = statusValidation.value;
    // A new task's "current" status is its birth state, QUEUED.
    const entry = resolveStatusEntry("QUEUED", status, {
      blockedReason: rawBlockedReason, waitingOn: rawWaitingOn, waitingReason: rawWaitingReason, checkLinks: rawCheckLinks, requireCheckLinks: createActor.actorType !== "user",
    });
    if (!entry.ok) return c.json({ error: entry.error }, 400);
    const agentBotId = fields.value.agentBotId ?? startingBot(createActor, status, fields.value.agentBotId);

    let validatedSteps: ValidatedStepInput[] | undefined;
    if (steps !== undefined) {
      const validation = validateStepInputs(steps);
      if (!validation.ok) return c.json({ error: validation.error }, 400);
      validatedSteps = validation.steps;
    }

    // REVIEW and NEEDS_USER require an assigned bot at creation too (TASK-465).
    // Reuse the same predicate with the birth state (QUEUED, unassigned) as
    // `current` so the rule has one source of truth.
    if (taskStore.reviewTransitionMissingBot({ status: "QUEUED", agentBotId: null }, { status, agentBotId })) {
      return c.json(
        { error: `Cannot create a task in ${status} without an assigned bot. Assign a bot first.` },
        400,
      );
    }

    const coordinator = await requestedCoordinator(fields.value.coordinatorBotId, Boolean(agentBotId), null);
    if (!coordinator.ok) return c.json({ error: coordinator.error }, coordinator.status);

    let position = 0;
    if (projectId) {
      if (!(await taskStore.projectExists(projectId))) return c.json({ error: `No project has the id ${projectId}` }, 400);
      position = (await taskStore.getMaxTaskPosition(projectId)) + 1;
    }

    // Audited as task.created with the write; createTask allocates the TASK-N
    // inside this transaction so concurrent creates cannot collide (TASK-2207).
    // Its project's updatedAt is bumped after the commit, before the publish.
    const result = await TaskUpdateHandler.run(createActor, async (ctx) => {
      const created = await ctx.createTask({
        title,
        description: description ?? null,
        outcome: outcome ?? null,
        imageUrls,
        labels: fields.value.labels,
        ...(createdLabels.labels && { imageLabels: createdLabels.labels }),
        status: status ?? "QUEUED",
        blockedReason: rawBlockedReason,
        waitingOn: rawWaitingOn,
        waitingReason: rawWaitingReason,
        checkLinks: rawCheckLinks,
        specArtifacts,
        priority: priority ?? "MEDIUM",
        projectId: projectId ?? null,
        agentBotId: agentBotId ?? null,
        coordinator: coordinator.request,
        position,
        steps: validatedSteps,
      });
      ctx.touchProjects(created.projectId);
      const mark = await markAssignment(ctx, {
        taskId: created.id, projectId: created.projectId, fromBotId: null, toBotId: created.agentBotId, status: created.status,
      }, holdInput.hold, requestUser(c) ?? botTurnUser(c));
      return { created, mark };
    }).catch((err: unknown) => ({ refused: refusedWrite(c, err) }));
    if ("refused" in result) return result.refused;
    const { created: task, mark } = result;
    const handoff = await handoffAfterAssignment(mark, task.id);
    const shown = await afterHandoff(task, handoff);
    await recordSpecApprovals(c, null, shown);

    return c.json(
      { ...shown, url: `/tasks/tasks/${shown.shortId}`, ...(handoff && { handoff }) },
      201,
    );
  });

  // GET /api/tasks/tasks/:id
  taskRoutes.get("/api/tasks/tasks/:id", async (c) => {
    const id = c.req.param("id");
    const task = await taskStore.getTaskFull(id);
    if (!task) {
      return c.json({ error: "Task not found" }, 404);
    }
    const dispatchDelivery = await reconcileTaskDispatchDelivery(task.id);
    // A dead delivery may have just released the dispatch claim.
    const current = dispatchDelivery?.status === "failed" || dispatchDelivery?.status === "cancelled"
      ? (await taskStore.getTaskFull(task.id)) ?? task : task;
    return c.json({ ...current, statusSince: await taskStore.getStatusSince(current.id), url: `/tasks/tasks/${current.shortId}`, dispatchDelivery });
  });

  // GET /api/tasks/tasks/:id/revisions: text a write replaced on the
  // response or description, newest first (TASK-2604). Restore by writing a
  // value back with a normal update.
  taskRoutes.get("/api/tasks/tasks/:id/revisions", async (c) => {
    const id = c.req.param("id");
    if (!id || id.length > 128) return c.json({ error: "Invalid task reference" }, 400);
    const taskId = await resolveTaskId(id);
    if (!taskId) return c.json({ error: "Task not found" }, 404);
    const rows = await prisma.agentTaskTextRevision.findMany({
      where: { taskId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { field: true, value: true, actorType: true, actorId: true, createdAt: true },
    });
    return c.json({ revisions: rows });
  });

  // PATCH /api/tasks/tasks/:id
  taskRoutes.patch("/api/tasks/tasks/:id", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json();
    const fields = parseTaskFields(body, "edit");
    if (!fields.ok) return c.json({ error: fields.error }, 400);
    const expected = parseExpectedTask(body.expected);
    if (!expected.ok) return c.json({ error: expected.error }, 400);
    const { modelId, projectId, agentBotId } = fields.value;
    const {
      status: rawStatus, dependsOnIds, position,
      blockedReason: rawBlockedReason, waitingOn: rawWaitingOn, waitingReason: rawWaitingReason,
      checkLinks: rawCheckLinks, focus: rawFocus, archived: rawArchived,
    } = body;

    // TASK-1526: image adds/removes, applied under the row lock.
    const imageEdit = parseImageUrlsEdit(body);
    if (!imageEdit.ok) return c.json({ error: imageEdit.error }, 400);
    // TASK-2494: image roles/captions, also applied under the row lock.
    const labelEdit = parseImageLabelsEdit(body);
    if (!labelEdit.ok) return c.json({ error: labelEdit.error }, 400);
    // TASK-3558: the design-spec artifacts, replaced or edited under the row lock.
    const specEdit = parseSpecArtifactsEdit(body);
    if (!specEdit.ok) return c.json({ error: specEdit.error }, 400);
    let specArtifacts: SpecArtifact[] | undefined;
    if (body.specArtifacts !== undefined) {
      const parsed = parseSpecArtifacts(body.specArtifacts);
      if (!parsed.ok) return c.json({ error: parsed.error }, 400);
      specArtifacts = parsed.value;
    }

    const holdInput = parseHold(body.hold);
    if (!holdInput.ok) return c.json({ error: holdInput.error }, 400);

    const current = await taskStore.getTaskPatchState(id);
    if (!current) {
      return c.json({ error: "Task not found" }, 404);
    }
    if (projectId && projectId !== current.projectId && !(await taskStore.projectExists(projectId))) {
      return c.json({ error: `No project has the id ${projectId}` }, 400);
    }

    // TASK-1380 focus: shape errors are 400 here; state (anchor focused, status
    // focusable) is decided under the focus lock in the patch write (409).
    let focus: FocusOp | undefined;
    if (rawFocus !== undefined) {
      const parsed = parseFocusInput(rawFocus);
      if (!parsed.ok) return c.json({ error: parsed.error }, 400);
      focus = parsed.value;
      if (focus.on && focus.anchorId !== undefined) {
        // An unknown anchor is simply not a focused task: 409 under the lock.
        const anchorId = (await resolveTaskId(focus.anchorId)) ?? focus.anchorId;
        if (anchorId === current.id) return c.json({ error: "focus.anchorId cannot be the task itself" }, 400);
        focus = { ...focus, anchorId };
      }
    }

    // Invalid enums are 400 even for a BUG task. Valid transitions are checked
    // below using the canonical value, before persistence or side effects.
    const statusValidation = normalizeTaskStatus(rawStatus);
    if (!statusValidation.ok) return c.json({ error: statusValidation.error }, 400);
    const status = statusValidation.value;
    const patchActor = resolveActor(c);
    const starter = startingBot(patchActor, status, agentBotId);

    // TASK-1380 archive: any actor may archive a task this PATCH leaves
    // COMPLETED, FAILED or CANCELLED; checked here for a fast 400 and again
    // under the row lock in the patch write (409 if the status moved since).
    let archived: boolean | undefined;
    if (rawArchived !== undefined) {
      const parsed = parseArchivedInput(rawArchived);
      if (!parsed.ok) return c.json({ error: parsed.error }, 400);
      archived = parsed.value;
      const error = archived ? archiveStatusError(status ?? String(current.status)) : null;
      if (error) return c.json({ error }, 400);
    }

    // What a status requires on entry (TASK-1368: BLOCKED's reason saying
    // what the operator must do or decide; TASK-1422: NEEDS_USER's check links for a
    // bot). Checked here for a fast 400 and again under the row lock in the
    // patch write (409).
    const entry = resolveStatusEntry(String(current.status), status, {
      blockedReason: rawBlockedReason, waitingOn: rawWaitingOn, waitingReason: rawWaitingReason, checkLinks: rawCheckLinks, currentCheckLinks: current.checkLinks,
      requireCheckLinks: patchActor.actorType !== "user",
    });
    if (!entry.ok) return c.json({ error: entry.error }, 400);

    // REVIEW and NEEDS_USER require an assigned bot, already on the task or
    // provided in this same PATCH (reviewTransitionMissingBot).
    const previewOwner = agentBotId !== undefined ? agentBotId : (current.agentBotId || starter);
    if (taskStore.reviewTransitionMissingBot(current, { status, agentBotId: previewOwner })) {
      return c.json(
        { error: `Cannot move task to ${status} without an assigned bot. Assign a bot first.` },
        400,
      );
    }

    const taskId = current.id;

    if (position !== undefined && (!Number.isInteger(position) || position < 0)) {
      return c.json({ error: "position must be a non-negative integer" }, 400);
    }

    let normalizedDependsOnIds: string[] | undefined;
    if (dependsOnIds !== undefined) {
      if (!Array.isArray(dependsOnIds) || !dependsOnIds.every((depId: unknown) => typeof depId === "string")) {
        return c.json({ error: "dependsOnIds must be an array of task IDs" }, 400);
      }
      normalizedDependsOnIds = normalizeDependencyIds(dependsOnIds);
      if (normalizedDependsOnIds.includes(taskId)) {
        return c.json({ error: "A task cannot depend on itself" }, 400);
      }
      try {
        await ensureDependencyTargetsExist(normalizedDependsOnIds);
      } catch (err) {
        return c.json({ error: publicErrorText(err, "task dependencies", "Invalid dependency") }, 400);
      }
      const cycle = await hasDependencyCycle(taskId, normalizedDependsOnIds);
      if (cycle) {
        return c.json({ error: "Circular dependency detected" }, 400);
      }
    }

    let autoModelId: string | null | undefined;
    if (agentBotId !== undefined && agentBotId !== current.agentBotId && modelId === undefined) {
      autoModelId = agentBotId
        ? await getBotDefaultModel(agentBotId).catch(() => null)
        : null;
    }

    const coordinator = await requestedCoordinator(
      fields.value.coordinatorBotId,
      Boolean(previewOwner) && (previewOwner !== current.agentBotId || (status !== undefined && status !== current.status)),
      current.coordinatorBotId,
    );
    if (!coordinator.ok) return c.json({ error: coordinator.error }, coordinator.status);

    // Resolve the candidate model outside the transaction, but apply it only
    // if the fallback actually claims the locked row. Never borrow the pre-read owner.
    const ownerFallback = starter
      ? { botId: starter, modelId: modelId === undefined ? await getBotDefaultModel(starter).catch(() => null) : null }
      : undefined;

    // The write decides status, focus and archive against the locked row and
    // audits everything it changed, for this actor, with the write.
    let patched: PatchTaskResult & { mark: Awaited<ReturnType<typeof markAssignment>> };
    try {
      patched = await TaskUpdateHandler.run(patchActor, async (ctx) => {
        const result = await ctx.patchTask({
          taskId,
          fields: {
            ...fields.value, status,
            blockedReason: rawBlockedReason,
            waitingOn: rawWaitingOn,
            waitingReason: rawWaitingReason,
            checkLinks: rawCheckLinks,
          },
          expected: expected.value,
          autoModelId,
          ownerFallback,
          coordinator: coordinator.request,
          dependsOnIds: normalizedDependsOnIds,
          position,
          focus,
          archived,
          imageEdit: imageEdit.value,
          labelEdit: labelEdit.value,
          specArtifacts,
          specArtifactsEdit: specEdit.value,
        });
        // The project it left and the one it is in: bumped after the commit, before the publish.
        ctx.touchProjects(result.fromProjectId, result.task.projectId);
        // TASK-2898: a new assignee is handed the card after the commit.
        const mark = await markAssignment(ctx, {
          taskId, projectId: result.task.projectId, fromBotId: result.fromAgentBotId,
          toBotId: result.task.agentBotId, status: result.task.status, fromStatus: result.fromStatus,
        }, holdInput.hold, requestUser(c) ?? botTurnUser(c));
        if (!mark) await markClaimedByAssignee(ctx, taskId, result.task.agentBotId);
        return { ...result, mark };
      });
    } catch (err) {
      return refusedWrite(c, err);
    }
    const { task, mark } = patched;
    const handoff = await handoffAfterAssignment(mark, task.id);
    const shown = await afterHandoff(task, handoff);
    await recordSpecApprovals(c, {
      status: patched.fromStatus, specArtifacts: patched.fromSpecArtifacts, checkLinks: patched.fromCheckLinks,
    }, shown, specArtifacts ?? specEdit.value?.add);

    return c.json({ ...shown, url: `/tasks/tasks/${shown.shortId}`, ...(handoff && { handoff }) });
  });

  // DELETE /api/tasks/tasks/:id
  taskRoutes.delete("/api/tasks/tasks/:id", async (c) => {
    const id = c.req.param("id");
    const task = await taskStore.getTaskDeleteState(id);
    if (!task) {
      return c.json({ error: "Task not found" }, 404);
    }

    // DELETED unless already deleted (it clears focus, audited); always audited as task.deleted.
    try {
      await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.softDeleteTask(task.id));
    } catch (err) {
      return refusedWrite(c, err);
    }

    return c.json({ ok: true });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // STEPS
  // ═══════════════════════════════════════════════════════════════════════

  // POST /api/tasks/tasks/:id/steps
  taskRoutes.post("/api/tasks/tasks/:id/steps", async (c) => {
    const id = c.req.param("id");
    const taskId = await resolveTaskId(id);
    if (!taskId) return c.json({ error: "Task not found" }, 404);

    const body = await c.req.json();
    const validation = validateStepInputs(body, { allowSingle: true });
    if (!validation.ok) return c.json({ error: validation.error }, 400);

    // Appended after the last step, the index read in the same transaction.
    const created = await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.createSteps(taskId, validation.steps));

    return c.json(created, 201);
  });

  // PATCH /api/tasks/tasks/:id/steps/:stepId
  taskRoutes.patch("/api/tasks/tasks/:id/steps/:stepId", async (c) => {
    const id = c.req.param("id");
    const stepId = c.req.param("stepId");
    const body = await c.req.json();
    const { title, status: rawStatus, type, output, filePath, startedAt, completedAt } = body;

    const taskId = await resolveTaskId(id);
    if (!taskId) return c.json({ error: "Task not found" }, 404);

    const validation = validateStepPatch({ type, status: rawStatus });
    if (!validation.ok) return c.json({ error: validation.error }, 400);
    const status = validation.value;

    // Audited as step.status_changed when the status changed. The task's
    // project is bumped after the commit, before the publish. A stepId of
    // another task is a 404 with nothing written (TASK-1129).
    const step = await TaskUpdateHandler.run(resolveActor(c), async (ctx) => {
      const updated = await ctx.updateStep(taskId, stepId, { title, status, type, output, filePath, startedAt, completedAt });
      if (!updated) return null;
      const owner = await ctx.tx.agentTask.findUnique({ where: { id: taskId }, select: { projectId: true } });
      ctx.touchProjects(owner?.projectId);
      return updated;
    });
    if (!step) return c.json({ error: "Step not found" }, 404);

    return c.json(step);
  });

  // DELETE /api/tasks/tasks/:id/steps/:stepId
  taskRoutes.delete("/api/tasks/tasks/:id/steps/:stepId", async (c) => {
    const id = c.req.param("id");
    const stepId = c.req.param("stepId");

    const taskId = await resolveTaskId(id);
    if (!taskId) return c.json({ error: "Task not found" }, 404);

    // Audited as step.deleted.
    const step = await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.deleteStep(taskId, stepId));
    if (!step) return c.json({ error: "Step not found" }, 404);

    return c.json({ ok: true });
  });

  // PATCH /api/tasks/tasks/:id/steps — bulk update a SUBSET of steps (TASK-721)
  // Body: { updates: [{ stepId, status?, output?, title?, type?, filePath? }, ...] }
  // One transaction; ids not belonging to the task are ignored. Any malformed
  // row (no stepId, bad type/status) is a 400 for the whole batch. Use to flip N
  // steps' status/output at once instead of N single PATCH calls.
  taskRoutes.patch("/api/tasks/tasks/:id/steps", async (c) => {
    const id = c.req.param("id");
    const taskId = await resolveTaskId(id);
    if (!taskId) return c.json({ error: "Task not found" }, 404);

    const body = await c.req.json().catch(() => ({}));
    const rawUpdates = Array.isArray(body?.updates) ? body.updates : Array.isArray(body) ? body : null;
    // Whole batch validated before any write: one malformed row rejects it all.
    const validated = validateStepBatchUpdates(rawUpdates);
    if (!validated.ok) return c.json({ error: validated.error }, 400);
    const { updates } = validated;

    // Audited as one batch step.status_changed.
    const steps = await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.updateSteps(taskId, updates));

    return c.json(steps);
  });

  // DELETE /api/tasks/tasks/:id/steps — bulk delete a SUBSET of steps (TASK-721)
  // Body: { stepIds: string[] }. One transaction; ids not belonging to the task
  // are ignored. Use to remove N steps at once instead of N single DELETE calls.
  taskRoutes.delete("/api/tasks/tasks/:id/steps", async (c) => {
    const id = c.req.param("id");
    const taskId = await resolveTaskId(id);
    if (!taskId) return c.json({ error: "Task not found" }, 404);

    const body = await c.req.json().catch(() => ({}));
    const stepIds = Array.isArray(body?.stepIds) ? body.stepIds : Array.isArray(body) ? body : null;
    if (!stepIds || !stepIds.every((s: unknown) => typeof s === "string")) {
      return c.json({ error: "stepIds (string[]) is required" }, 400);
    }

    // Audited as one batch step.deleted.
    const deleted = await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.deleteSteps(taskId, stepIds));

    return c.json({ ok: true, deleted: deleted.length });
  });

  // PUT /api/tasks/tasks/:id/steps — bulk replace ALL steps (TASK-434)
  // Body: array of step objects (or a single object). Transactional delete-all +
  // recreate, reindexed from 0. Use to set an entire step plan at once instead of
  // N create/delete calls.
  taskRoutes.put("/api/tasks/tasks/:id/steps", async (c) => {
    const id = c.req.param("id");
    const taskId = await resolveTaskId(id);
    if (!taskId) return c.json({ error: "Task not found" }, 404);

    const body = await c.req.json();
    const validation = validateStepInputs(body, { allowSingle: true });
    if (!validation.ok) return c.json({ error: validation.error }, 400);

    // Audited as step.replaced_all.
    const steps = await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.replaceSteps(taskId, validation.steps));

    return c.json(steps);
  });

  // POST /api/tasks/tasks/:id/steps/reorder — set step order (TASK-434)
  // Body: { stepIds: string[] } — the desired absolute order. Ids not belonging
  // to the task are ignored; ids omitted keep their current position.
  taskRoutes.post("/api/tasks/tasks/:id/steps/reorder", async (c) => {
    const id = c.req.param("id");
    const taskId = await resolveTaskId(id);
    if (!taskId) return c.json({ error: "Task not found" }, 404);

    const body = await c.req.json().catch(() => ({}));
    const stepIds = Array.isArray(body?.stepIds) ? body.stepIds : Array.isArray(body) ? body : null;
    if (!stepIds || !stepIds.every((s: unknown) => typeof s === "string")) {
      return c.json({ error: "stepIds (string[]) is required" }, 400);
    }

    await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.reorderSteps(taskId, stepIds));

    const steps = await taskStore.getTaskWithSteps(id);
    return c.json(steps?.steps ?? []);
  });
}

/** A sent, refused or unneeded handoff moved the card after the write: show it as it now stands. */
async function afterHandoff<T extends { id: string }>(task: T, handoff: HandoffResult | null): Promise<T> {
  if (!handoff || handoff.state === "queued_behind" || handoff.state === "held") return task;
  return ((await taskStore.getTaskFull(task.id)) as T | null) ?? task;
}
