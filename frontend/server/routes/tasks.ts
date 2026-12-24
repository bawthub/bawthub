/**
 * Agent task & project Prisma routes — ported from src/app/api/tasks/.
 *
 * Task CRUD and steps register via task-records; remaining groups live here:
 *   Tasks:        GET/POST /api/tasks/tasks, GET/PATCH/DELETE /api/tasks/tasks/:id
 *   Steps:        POST /api/tasks/tasks/:id/steps, PATCH/DELETE .../steps/:stepId
 *                 PUT/PATCH/DELETE /api/tasks/tasks/:id/steps (bulk replace/update/delete)
 *   Dispatch:     POST /api/tasks/tasks/:id/dispatch
 *   Dependencies: POST/DELETE /api/tasks/tasks/:id/dependencies
 *   Promote:      POST /api/tasks/tasks/:id/promote
 *   Regenerate:   POST /api/tasks/tasks/:id/regenerate
 *   Chain notes:  POST /api/tasks/tasks/:id/activity (service only, task_chain.*)
 *   Reorder:      POST /api/tasks/tasks/reorder
 *   Focus:        POST /api/tasks/tasks/focus/reorder (task-focus)
 *   Archive:      POST /api/tasks/tasks/archive-all, .../unarchive (task-archive)
 *   Projects:     GET/POST /api/tasks/projects, GET/PATCH/DELETE .../projects/:id
 *   Context:      GET /api/tasks/projects/:id/context
 *   Grid:         GET /api/tasks/grid
 *   Board:        GET /api/tasks/board
 *   Activity:     GET /api/tasks/activity
 *   Cron:         GET/POST /api/tasks/cron/project-manager
 *   Docs:         GET /api/tasks/docs
 *   Fleet:        GET /api/tasks/fleet, GET /api/tasks/refs (task-fleet)
 */

import { readImageLabels } from "@/lib/taskImageLabels";
import { Hono, type Context } from "hono";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { resolveLlmUrl } from "../lib/llmUrl";
import { activityRow, CRON_PM_ACTOR, resolveActor } from "../lib/agentActivity";
import { verifiedServiceCaller } from "../lib/identity/serviceCaller";
import { boundUser } from "../lib/identity/requestUser";
import * as taskStore from "../lib/taskStore";
import { mergeReorder } from "../lib/taskReorder";
import { gridRowOf } from "../lib/taskGridRows";
import { TaskUpdateHandler, claims } from "../lib/taskWrites/handler";
import { publishProjectChanged } from "../lib/taskWrites/publish";
// Importing taskEmbeddings at boot registers nudgeTaskEmbeddings() on the
// afterTaskWrite hook (TASK-417 join point) as a module-load side effect.
import { searchTasksSemantic, backfillTaskEmbeddings, reconcileTaskEmbeddings } from "../lib/taskEmbeddings";
import {
  dependencySelect,
  ensureDependencyTargetsExist,
  hasDependencyCycle,
} from "../lib/dependencyUtils";
import { getBotDefaultModel, listBots } from "../lib/botInfo";
import { canDispatchTo, cronAgentBots, dispatchableBots, INACTIVE_DISPATCH_ERROR } from "../lib/dispatchEligibility";
import { buildDispatchUrl, normalizeDispatchOrigin, resolveDispatchOrigin } from "../lib/dispatchOrigin";
import {
  fetchPromptTemplate,
  renderTaskPromptTemplate,
} from "../lib/taskPromptTemplate";
import { loadPlanningTemplate, PLANNING_PROMPT_KEY, renderPlanningMessage } from "../lib/planningPrompt";
import { buildDispatchPrompt, dispatchTaskToLlmBawt } from "../lib/taskDispatchService";
import { isAmbiguousCompletionStatus, recordCronAdmissionIntent, recordQueuedTaskDispatch, reconcileTaskDispatchDelivery, recordTaskDispatchChatFallback, submitTaskDispatchDelivery, taskDispatchAdmissionCurrent } from "../lib/taskDispatchDelivery";
import { resolveTaskDispatchSession } from "../lib/taskDispatchSession";
import { TaskConversationStoreError, upsertTaskAssociation } from "../lib/taskConversationStore";
import { boardQueryOf, buildBoardView, buildFinishedView, finishedCursorOf } from "../lib/taskBoardView";
// resolveLlmUrl is used only by the cron auto-dispatch and planner blocks
// below — the explicit dispatch handler delegates that resolution to
// `dispatchTaskToLlmBawt`. Keep the import for clarity.
import { formatTaskAttachments } from "@/lib/taskAttachmentUrls";
import { completeTaskRegeneration, TaskRegenerationError } from "../lib/taskRegeneration";
import { OUTCOME_FIELD_RULE } from "@/lib/taskOutcome";
import type { AppEnv } from "../lib/env";
import { registerTaskRecordRoutes } from "./task-records";
import { registerTaskFocusRoutes } from "./task-focus";
import { registerTaskArchiveRoutes } from "./task-archive";
import { registerTaskFleetRoutes } from "./task-fleet";
import { registerTaskHomeRoutes } from "./task-home";
import { publicErrorText } from "../lib/publicError";
import { decodeActivityCursor, encodeActivityCursor } from "../lib/activityCursor";
import { campusChangedIds, readCampusTasks } from "../lib/taskCampus";
import { CAMPUS_NOTES_LIMIT } from "@/lib/taskCampus";

export const taskRoutes = new Hono<AppEnv>();

// ── Shared helpers ───────────────────────────────────────────────────
//
// TASK-702: the prompt-template cache + renderer moved to
// `../lib/taskPromptTemplate.ts` and are imported above. Keep this section
// small — new dispatch/session logic belongs in focused modules under
// `server/lib/`, not in this already-oversized router file.

registerTaskRecordRoutes(taskRoutes);
registerTaskHomeRoutes(taskRoutes);

// ═══════════════════════════════════════════════════════════════════════
// DISPATCH
// ═══════════════════════════════════════════════════════════════════════

taskRoutes.post("/api/tasks/tasks/:id/dispatch", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json();
  const { botId, userId } = body as { botId: string; userId?: string };

  if (!botId) return c.json({ error: "botId is required" }, 400);

  // TASK-1337: dispatch runs as the request's user; a body userId may only confirm it.
  const dispatchUserId = boundUser(c, userId);
  if (dispatchUserId instanceof Response) return dispatchUserId;

  // TASK-1329: inactive (or unknown) bots take no dispatched work; refused before the claim.
  if (!(await canDispatchTo(botId))) return c.json({ error: INACTIVE_DISPATCH_ERROR, code: "bot_inactive" }, 400);

  const existing = await taskStore.getTaskById(id);
  if (!existing) return c.json({ error: "Task not found" }, 404);

  const dispatchedModel = await getBotDefaultModel(botId).catch(() => null);

  // The claim and its task.dispatched audit commit together; the project is
  // bumped after the commit, before the publish. Finished work is not
  // reopened, and only a human may dispatch a BUG task (the PATCH BUG lock).
  const actor = resolveActor(c);
  // Carry this attempt's identity, not a clock or physical row version.
  // Re-dispatch and lifecycle edits invalidate it; embedding maintenance does not.
  const claimId = await TaskUpdateHandler.run(actor, async (ctx) => {
    if (!(await ctx.writeStatus(claims.dispatchClaim(id, botId, dispatchedModel, { allowBug: actor.actorType === "user" })))) return null;
    const claimed = await ctx.tx.agentTask.findUniqueOrThrow({ where: { id }, select: { dispatchClaimId: true } });
    await ctx.record({
      type: "task.dispatched", taskId: id, projectId: existing.projectId,
      meta: { botId, userId: dispatchUserId, triggerMessageId: claimed.dispatchClaimId },
    });
    ctx.touchProjects(existing.projectId);
    return claimed.dispatchClaimId;
  });
  if (!claimId) {
    return c.json({ error: `Task is ${existing.status} and cannot be dispatched`, code: "task_not_dispatchable" }, 409);
  }

  const fallbackOrigin = process.env.AGENT_ORIGIN || c.req.header("origin") || "http://localhost:3000";

  // TASK-702: fire-and-forget the dispatch orchestrator. All session/turn
  // resolution, prompt assembly, association writes, and status
  // transitions live in `lib/taskDispatchService.ts` — this route stays a
  // thin coordinator (validate + claim + activity + delegate). Errors are
  // logged there and reflected in the task's REVIEW/FAILED status.
  void dispatchTaskToLlmBawt({
    taskId: id,
    botId,
    claimId,
    userId: dispatchUserId,
    fallbackOrigin,
    onQueued: async (outcome) => {
      if (!outcome.deliveryId || !outcome.triggerMessageId) throw new Error("Queued dispatch lacks exact identity");
      await recordQueuedTaskDispatch(id, {
        deliveryId: outcome.deliveryId, triggerMessageId: outcome.triggerMessageId,
        botId, userId: dispatchUserId, status: "queued", origin: "manual", claimId,
      });
    },
  }).catch((err) => {
    // Any uncaught exception here (the service already handles the known
    // failure modes by marking the task FAILED) is truly unexpected and
    // must not be silent.
    console.error("[dispatch] Unhandled dispatch orchestrator failure:", err);
  });

  return c.json({ ok: true, status: "dispatched" });
});

// ═══════════════════════════════════════════════════════════════════════
// DEPENDENCIES
// ═══════════════════════════════════════════════════════════════════════

taskRoutes.post("/api/tasks/tasks/:id/dependencies", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json();
  const depId = typeof body.depId === "string" ? body.depId : null;
  if (!depId) return c.json({ error: "depId is required" }, 400);

  const task = await taskStore.getTaskIdByRef(id);
  if (!task) return c.json({ error: "Task not found" }, 404);
  if (task.id === depId) return c.json({ error: "A task cannot depend on itself" }, 400);

  try { await ensureDependencyTargetsExist([depId]); } catch (err) {
    return c.json({ error: publicErrorText(err, "task dependencies", "Invalid dependency") }, 400);
  }
  if (await hasDependencyCycle(task.id, [depId])) {
    return c.json({ error: "Circular dependency detected" }, 400);
  }

  const updated = await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.connectDependency(task.id, depId));
  return c.json(updated);
});

taskRoutes.delete("/api/tasks/tasks/:id/dependencies", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const depFromBody = typeof body.depId === "string" ? body.depId : null;
  const depId = depFromBody ?? c.req.query("depId");
  if (!depId) return c.json({ error: "depId is required" }, 400);

  const task = await taskStore.getTaskIdByRef(id);
  if (!task) return c.json({ error: "Task not found" }, 404);

  const updated = await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.disconnectDependency(task.id, depId));
  return c.json(updated);
});

// ═══════════════════════════════════════════════════════════════════════
// PROMOTE / REGENERATE / REORDER
// ═══════════════════════════════════════════════════════════════════════

taskRoutes.post("/api/tasks/tasks/:id/promote", async (c) => {
  const id = c.req.param("id");
  const task = await taskStore.getTaskWithSteps(id);
  if (!task) return c.json({ error: "Task not found" }, 404);

  // The new project, the move into it and the task.promoted audit commit together.
  const project = await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.promoteTask(task));

  return c.json(project, 201);
});

taskRoutes.post("/api/tasks/tasks/:id/regenerate", async (c) => {
  const id = c.req.param("id");
  const task = await taskStore.getTaskWithProject(id);
  if (!task) return c.json({ error: "Task not found" }, 404);

  const taskId = task.id;
  const description = task.description || task.title;

  let projectContext = "";
  if (task.project) {
    projectContext = `\n\nProject: ${task.project.name}\n\nContext:\n${task.project.contextPrompt}`;
  }

  const systemPrompt = `You are a task planning assistant. Given a user's description of work to be done, generate a structured task plan.${projectContext}\n\nRespond with a JSON object with this exact structure:\n{\n  "title": "A concise task title (max 80 chars)",\n  "steps": [\n    { "title": "Step description", "type": "PLAN" }\n  ]\n}\n\nValid step types: PLAN, READ_FILE, EDIT_FILE, CREATE_FILE, DELETE_FILE, RUN_COMMAND, SEARCH, ASK_USER, REVIEW\n\nKeep steps concrete and actionable. Usually 3-8 steps. Respond with ONLY the JSON object, no markdown fences.`;

  try {
    const text = await completeTaskRegeneration({
      prompt: description,
      system: systemPrompt,
      imageUrls: task.imageUrls,
      origin: process.env.AGENT_ORIGIN || "http://localhost:3000",
    });

    const cleaned = text.replace(/```json\s*/g, "").replace(/```\s*/g, "").trim();
    const plan = JSON.parse(cleaned);

    const newTitle = plan.title || task.title;
    const newSteps = (plan.steps || []).map((s: { title: string; type?: string }) => ({
      title: s.title, type: s.type || "PLAN",
    }));

    // Audited as task.regenerated.
    const updated = await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.regenerateTask(taskId, newTitle, newSteps));

    return c.json(updated);
  } catch (err) {
    if (err instanceof TaskRegenerationError) {
      return c.json({ error: `Regeneration failed: ${err.message}` }, err.status);
    }
    const message = publicErrorText(err, "task regenerate", "Unknown error");
    return c.json({ error: `Regeneration failed: ${message}` }, 500);
  }
});

// TASK-2700: the llm-bawt chain check notes a missing next event, its
// escalation or its repair on the card. Service token only, chain types only.
// The checker names itself as the task-chain cron job: with sign-in sessions
// off, a bearer-only request carries no verified caller at all.
const CHAIN_ACTIVITY_TYPE = /^task_chain\.[a-z_]{1,40}$/;
const CHAIN_ACTIVITY_META_BYTES = 4000;
const CHAIN_CRON_JOB = "task-chain";

function chainCaller(c: Context): boolean {
  const caller = verifiedServiceCaller(c);
  return caller?.kind === "service" || (caller?.kind === "cron" && caller.job === CHAIN_CRON_JOB);
}

taskRoutes.post("/api/tasks/tasks/:id/activity", async (c) => {
  if (!chainCaller(c)) return c.json({ error: "service caller required" }, 403);
  const body = await c.req.json().catch(() => null) as { type?: unknown; meta?: unknown } | null;
  const type = typeof body?.type === "string" ? body.type : "";
  if (!CHAIN_ACTIVITY_TYPE.test(type)) return c.json({ error: "type must be a task_chain.* activity" }, 400);
  const meta = body?.meta && typeof body.meta === "object" && !Array.isArray(body.meta)
    ? body.meta as Record<string, unknown> : {};
  if (JSON.stringify(meta).length > CHAIN_ACTIVITY_META_BYTES) return c.json({ error: "meta is too large" }, 400);
  const task = await taskStore.getTaskDeleteState(c.req.param("id"));
  if (!task || task.status === "DELETED") return c.json({ error: "Task not found" }, 404);
  await prisma.agentActivity.create({
    data: activityRow({ type, actorType: "system", actorId: "task-chain", taskId: task.id, projectId: task.projectId, meta }),
  });
  return c.json({ ok: true }, 201);
});

taskRoutes.post("/api/tasks/tasks/reorder", async (c) => {
  const body = await c.req.json();
  const projectId = body.projectId as string | undefined;
  const orderedIds = (body.orderedIds ?? body.order) as string[] | undefined;

  if (!projectId || !Array.isArray(orderedIds) || orderedIds.length === 0) {
    return c.json({ error: "projectId and orderedIds[] are required" }, 400);
  }

  const tasks = await taskStore.findProjectTasksByIds(projectId, orderedIds);

  if (tasks.length !== orderedIds.length) {
    return c.json({ error: "All task IDs must belong to the specified project" }, 400);
  }

  // TASK-2253: the list may be filtered; keep hidden tasks' slots.
  const fullOrder = mergeReorder(await taskStore.findProjectTaskOrder(projectId), orderedIds);
  await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.reorderTasks(fullOrder));

  return c.json({ ok: true });
});

registerTaskFocusRoutes(taskRoutes);
registerTaskArchiveRoutes(taskRoutes);
registerTaskFleetRoutes(taskRoutes);

// ═══════════════════════════════════════════════════════════════════════
// EMBEDDINGS / SEMANTIC SEARCH (TASK-417)
// ═══════════════════════════════════════════════════════════════════════

// POST /api/tasks/tasks/search/semantic
// Body: { query|q: string, limit?: number }. Cosine search over task content +
// response vectors; degrades to keyword (ILIKE) when the embed service is down.
taskRoutes.post("/api/tasks/tasks/search/semantic", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const query = typeof body.query === "string" ? body.query : typeof body.q === "string" ? body.q : "";
  const limit = Number.isInteger(body.limit) && body.limit > 0 ? Math.min(body.limit, 100) : 20;
  if (!query.trim()) return c.json({ error: "query is required" }, 400);
  const result = await searchTasksSemantic(query, { limit });
  return c.json(result);
});

// POST /api/tasks/tasks/embeddings/reconcile
// Admin: (re)embed stale tasks. Body { full?: boolean } — full (default) loops
// until no stale rows remain; full=false runs a single bounded pass.
taskRoutes.post("/api/tasks/tasks/embeddings/reconcile", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const full = body.full !== false;
  const result = full ? await backfillTaskEmbeddings() : await reconcileTaskEmbeddings();
  return c.json({ ok: true, ...result });
});

// ═══════════════════════════════════════════════════════════════════════
// PROJECTS
// ═══════════════════════════════════════════════════════════════════════

taskRoutes.get("/api/tasks/projects", async (c) => {
  const detail = c.req.query("detail") === "true";
  const projects = await prisma.agentProject.findMany({
    orderBy: { updatedAt: "desc" },
    include: detail
      ? {
          _count: { select: { tasks: true } },
          tasks: {
            orderBy: [{ position: "asc" }, { createdAt: "desc" }],
            include: {
              project: { select: { id: true, name: true, color: true, icon: true } },
              steps: { orderBy: { orderIndex: "asc" } },
              dependsOn: { select: dependencySelect },
            },
          },
        }
      : { _count: { select: { tasks: true } } },
  });
  return c.json(projects);
});

taskRoutes.post("/api/tasks/projects", async (c) => {
  const body = await c.req.json();
  const { name, description, contextPrompt, color, icon, agentBotId } = body;
  if (!name) return c.json({ error: "name is required" }, 400);
  const project = await prisma.agentProject.create({
    data: {
      name, description: description ?? null, contextPrompt: contextPrompt ?? "",
      color: color ?? "#3b82f6", icon: icon ?? "layers",
      ...(agentBotId !== undefined && { agentBotId }),
    },
  });
  void publishProjectChanged(new Set([project.id]));
  return c.json(project, 201);
});

taskRoutes.get("/api/tasks/projects/:id", async (c) => {
  const id = c.req.param("id");
  const project = await prisma.agentProject.findUnique({
    where: { id },
    include: { tasks: { orderBy: { createdAt: "desc" }, include: { steps: { orderBy: { orderIndex: "asc" } } } } },
  });
  if (!project) return c.json({ error: "Project not found" }, 404);
  return c.json(project);
});

taskRoutes.patch("/api/tasks/projects/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json();
  const { name, description, contextPrompt, color, icon, agentBotId } = body;
  const project = await prisma.agentProject.update({
    where: { id },
    data: {
      ...(name !== undefined && { name }),
      ...(description !== undefined && { description }),
      ...(contextPrompt !== undefined && { contextPrompt }),
      ...(color !== undefined && { color }),
      ...(icon !== undefined && { icon }),
      ...(agentBotId !== undefined && { agentBotId }),
    },
  });
  void publishProjectChanged(new Set([project.id]));
  return c.json(project);
});

taskRoutes.delete("/api/tasks/projects/:id", async (c) => {
  const id = c.req.param("id");
  // Its tasks stay, unassigned; the delete touches them.
  await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.deleteProject(id));
  // After the commit: the run publishes the unassigned tasks; this tells
  // project lists the project is gone, even when it had no tasks (TASK-1402).
  void publishProjectChanged(new Set([id]));
  return c.json({ ok: true });
});

// GET /api/tasks/projects/:id/context
taskRoutes.get("/api/tasks/projects/:id/context", async (c) => {
  const id = c.req.param("id");
  const project = await prisma.agentProject.findUnique({
    where: { id }, select: { name: true, contextPrompt: true },
  });
  if (!project) return new Response("Project not found", { status: 404 });
  const text = `# ${project.name}\n\n## Context\n\n${project.contextPrompt}`;
  return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
});


// ═══════════════════════════════════════════════════════════════════════
// GRID / ACTIVITY / DOCS
// ═══════════════════════════════════════════════════════════════════════

taskRoutes.get("/api/tasks/grid", async (c) => {
  const includeDeleted = c.req.query("includeDeleted") === "1";
  const tasks = await taskStore.listGridTasks(includeDeleted);
  const rows = tasks.map(gridRowOf);
  return c.json({ tasks: rows, total: rows.length });
});

// TASK-1346: grid rows carry only excerpts of description/response, so All
// Tasks search asks here for the tasks whose full text matches.
taskRoutes.get("/api/tasks/grid/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  if (q.length < 2) return c.json({ ids: [] });
  return c.json({ ids: await taskStore.findTaskIdsByText(q.slice(0, 200)) });
});

// TASK-1460: the board as bots read it. The same query params as the board
// page's URL (view, updated, q, project, bot, priority), plus limit (rows per
// lane) and rows (all|active|finished, TASK-1555), laid out by the page's own lane
// rules (lib/taskBoard) with every column shown: hidden columns are a browser
// preference.
taskRoutes.get("/api/tasks/board", async (c) => {
  const parsed = boardQueryOf((key) => c.req.query(key));
  if ("error" in parsed) return c.json({ error: parsed.error }, 400);
  if (parsed.rows === "finished") {
    // TASK-3929: everything finished in the window, grouped by bot, paged by cursor.
    const cursor = finishedCursorOf(c.req.query("cursor"));
    if (cursor && "error" in cursor) return c.json(cursor, 400);
    const finished = buildFinishedView(await taskStore.listGridTasks(false), parsed.scope, Date.now(), parsed.limit, cursor);
    return "error" in finished ? c.json(finished, 409) : c.json(finished);
  }
  const tasks = await taskStore.listGridTasks(false);
  return c.json(buildBoardView(tasks, parsed.scope, Date.now(), parsed.limit, parsed.rows));
});

taskRoutes.get("/api/tasks/activity", async (c) => {
  if (c.req.query("view") === "campus") {
    c.header("Cache-Control", "private, no-store");
    return c.json(await readCampusTasks(
      campusChangedIds(c.req.query("changed")),
      campusChangedIds(c.req.query("previous"), CAMPUS_NOTES_LIMIT),
      Number(c.req.query("after")),
    ));
  }
  const limit = Math.max(1, Math.min(parseInt(c.req.query("limit") || "50") || 50, 200));
  const offset = Math.max(0, parseInt(c.req.query("offset") || "0") || 0);
  const type = c.req.query("type");
  const actorId = c.req.query("actorId");
  const taskRef = c.req.query("taskId");
  const projectId = c.req.query("projectId");
  const grouped = c.req.query("grouped") === "true";
  const cursorParam = c.req.query("cursor");

  // TASK-1534: a task filter accepts TASK-N as well as the cuid.
  let taskId = taskRef;
  if (taskRef && /^TASK-\d+$/i.test(taskRef)) {
    const row = await prisma.agentTask.findUnique({ where: { shortId: taskRef.toUpperCase() }, select: { id: true } });
    if (!row) return c.json({ error: `Task ${taskRef} not found` }, 404);
    taskId = row.id;
  }

  const where: Prisma.AgentActivityWhereInput = {
    ...(type && { type }),
    ...(actorId && { actorId }),
    ...(taskId && { taskId }),
    ...(projectId && { projectId }),
  };

  if (!grouped) {
    // Newest first with the id as tie-break, so a cursor read never skips or
    // repeats a row when new events arrive between pages (offset still works).
    const after = cursorParam ? decodeActivityCursor(cursorParam) : null;
    if (cursorParam && !after) return c.json({ error: "Invalid cursor" }, 400);
    const pageWhere: Prisma.AgentActivityWhereInput = after
      ? { AND: [where, { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] }] }
      : where;
    const [rows, total] = await Promise.all([
      prisma.agentActivity.findMany({
        where: pageWhere, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        ...(after ? {} : { skip: offset }), take: limit + 1,
        include: {
          task: { select: { id: true, shortId: true, title: true, status: true } },
          project: { select: { id: true, name: true, color: true, icon: true } },
        },
      }),
      prisma.agentActivity.count({ where }),
    ]);
    const activities = rows.slice(0, limit);
    const last = activities.at(-1);
    const nextCursor = rows.length > limit && last ? encodeActivityCursor(last) : null;
    return c.json({ activities, total, limit, offset: after ? null : offset, nextCursor });
  }

  // Grouped path
  const conditions: Prisma.Sql[] = [];
  if (type) conditions.push(Prisma.sql`"type" = ${type}`);
  if (actorId) conditions.push(Prisma.sql`"actorId" = ${actorId}`);
  if (taskId) conditions.push(Prisma.sql`"taskId" = ${taskId}`);
  if (projectId) conditions.push(Prisma.sql`"projectId" = ${projectId}`);

  const whereClause = conditions.length > 0
    ? Prisma.sql`WHERE ${Prisma.join(conditions, " AND ")}`
    : Prisma.empty;

  const groups = await prisma.$queryRaw<Array<{ id: string; eventCount: number }>>`
    SELECT "id", "eventCount" FROM (
      SELECT "id",
        ROW_NUMBER() OVER (PARTITION BY COALESCE("taskId", "id") ORDER BY "createdAt" DESC)::int AS rn,
        COUNT(*) OVER (PARTITION BY COALESCE("taskId", "id"))::int AS "eventCount",
        MAX("createdAt") OVER (PARTITION BY COALESCE("taskId", "id")) AS "groupLatest"
      FROM "AgentActivity" ${whereClause}
    ) sub WHERE rn = 1 ORDER BY "groupLatest" DESC LIMIT ${limit} OFFSET ${offset}`;

  const [{ count: totalGroups }] = await prisma.$queryRaw<[{ count: number }]>`
    SELECT COUNT(DISTINCT COALESCE("taskId", "id"))::int AS "count" FROM "AgentActivity" ${whereClause}`;

  if (groups.length === 0) return c.json({ activities: [], total: totalGroups, limit, offset });

  const activityIds = groups.map((g) => g.id);
  const eventCountMap = new Map(groups.map((g) => [g.id, g.eventCount]));

  const activities = await prisma.agentActivity.findMany({
    where: { id: { in: activityIds } },
    include: {
      task: { select: { id: true, shortId: true, title: true, status: true } },
      project: { select: { id: true, name: true, color: true, icon: true } },
    },
  });

  const activityMap = new Map(activities.map((a) => [a.id, a]));
  const orderedActivities = activityIds
    .map((aid) => {
      const activity = activityMap.get(aid);
      if (!activity) return null;
      return { ...activity, eventCount: eventCountMap.get(aid) ?? 1 };
    })
    .filter(Boolean);

  return c.json({ activities: orderedActivities, total: totalGroups, limit, offset });
});

// Origin for agent-facing links the browser copies or embeds (same rule as
// dispatch: runtime override, then AGENT_ORIGIN, then the request origin), so
// the client never falls back to whichever host the browser happens to use.
taskRoutes.get("/api/tasks/agent-origin", async (c) => {
  const url = new URL(c.req.url);
  const fallbackOrigin = process.env.AGENT_ORIGIN || c.req.header("origin") || `${url.protocol}//${url.host}`;
  let origin = normalizeDispatchOrigin(fallbackOrigin) ?? fallbackOrigin;
  try {
    origin = await resolveDispatchOrigin({ llmUrl: await resolveLlmUrl(), fallbackOrigin });
  } catch { /* llm-bawt unreachable: keep the env/request origin */ }
  return c.json({ origin });
});

taskRoutes.get("/api/tasks/docs", async (c) => {
  const taskId = c.req.query("task");
  const url = new URL(c.req.url);
  const origin = c.req.query("origin") || process.env.AGENT_ORIGIN || `${url.protocol}//${url.host}`;

  let taskSection = "";
  if (taskId) {
    const task = await taskStore.getDocsTask(taskId);
    if (task) {
      const lines = [
        "---", "", `## Your Task: ${task.shortId}: ${task.title}`, "",
        `Status: ${task.status} | Priority: ${task.priority}${task.project ? ` | Project: ${task.project.name}` : ""}`,
        `Task URL: ${origin}/api/tasks/tasks/${task.id}`,
      ];
      if (task.outcome?.trim()) lines.push("", "### Outcome (plain-language behavior change)", "", task.outcome.trim());
      if (task.description?.trim()) lines.push("", task.description.trim());
      if (task.imageUrls.length > 0) {
        lines.push("", formatTaskAttachments(task.imageUrls, origin, readImageLabels(task.imageLabels)));
      }
      if (task.steps.length > 0) {
        lines.push("", "### Steps");
        for (const step of task.steps) {
          const check = step.status === "COMPLETED" ? "x" : " ";
          lines.push(`- [${check}] ${step.title} (id: ${step.id}) [${step.status}]`);
        }
      }
      if (task.project?.contextPrompt?.trim()) {
        lines.push("", "### Project Context", "", task.project.contextPrompt.trim());
      }
      taskSection = `\n\n${lines.join("\n")}`;
    }
  }

  const DOCS_TEMPLATE = `# Task System\n\nBase: {origin}\n\n## Status Lifecycle\n\nTasks: QUEUED → PLANNING → REFINED → IN_PROGRESS → REVIEW → COMPLETED\nSteps: PENDING → RUNNING → COMPLETED | FAILED | SKIPPED\n\nCRITICAL: The agent doing the work sets the task to \`REVIEW\` when done —\nnever \`COMPLETED\` on its own work. Closure:\n- Visual UI/UX the user can see stays in \`REVIEW\` for the user; put the dev URL\n  and exact steps to check in \`response\`.\n- Everything else (backend, infra, tooling): a coordinator\n  closes it to \`COMPLETED\` once there is a recorded review, a pushed commit,\n  and verification evidence in \`outcome\`.\nSteps are owned by agents — set them to \`COMPLETED\` / \`FAILED\` / \`SKIPPED\`\nas you work.\n\n## Endpoints\n\nTasks: GET|POST {origin}/api/tasks/tasks\nTask: GET|PATCH|DELETE {origin}/api/tasks/tasks/{id}\nSteps: POST {origin}/api/tasks/tasks/{id}/steps\nStep: PATCH|DELETE {origin}/api/tasks/tasks/{id}/steps/{stepId}\nProjects: GET|POST {origin}/api/tasks/projects\nProject: GET|PATCH|DELETE {origin}/api/tasks/projects/{id}\nContext: GET {origin}/api/tasks/projects/{id}/context\nActivity: GET {origin}/api/tasks/activity\n\n## Working a Task\n\n1. PATCH task: {"status": "IN_PROGRESS", "modelId": "your-model"}\n2. For each step: PATCH step {"status": "RUNNING"} then {"status": "COMPLETED", "output": "..."}\n3. PATCH task: {"status": "REVIEW", "response": "summary of work", "outcome": "plain-language behavior change delivered", "checkLinks": [{"label": "where", "path": "/app-relative/path", "steps": ["what to check"]}]}\n   ${OUTCOME_FIELD_RULE}\n   checkLinks is required for REVIEW: the pages to open (app-relative paths, no host), each with 1-4 plain steps saying what to check. Open each one yourself first.\n   If failed: {"status": "FAILED", "response": "what went wrong"}{task_section}`;

  const llmUrl = await resolveLlmUrl();
  const template = await fetchPromptTemplate("agents.docs", llmUrl);
  const body = renderTaskPromptTemplate(template || DOCS_TEMPLATE, {
    origin,
    task_section: taskSection,
  });

  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
});

// ═══════════════════════════════════════════════════════════════════════
// CRON
// ═══════════════════════════════════════════════════════════════════════

let cronRunning = false;
const MAX_DISPATCHES_PER_RUN = 3;
const MAX_PLANNING_NUDGES_PER_RUN = 2;
const PLANNING_COOLDOWN_MS = 30 * 60 * 1000;

const PRIORITY_ORDER: Record<string, number> = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3, NONE: 4 };

taskRoutes.get("/api/tasks/cron/project-manager", (c) => {
  return c.json({
    status: cronRunning ? "running" : "idle",
    config: { maxDispatches: MAX_DISPATCHES_PER_RUN, maxPlanningNudges: MAX_PLANNING_NUDGES_PER_RUN, planningCooldownMs: PLANNING_COOLDOWN_MS },
  });
});

taskRoutes.post("/api/tasks/cron/project-manager", async (c) => {
  if (cronRunning) return c.json({ ok: false, error: "Cron already running" }, 409);
  cronRunning = true;

  try {
    const llmUrl = await resolveLlmUrl();
    const origin = await resolveDispatchOrigin({
      llmUrl,
      fallbackOrigin: process.env.AGENT_ORIGIN || "http://localhost:3000",
    });
    const result = { ok: true, actions: [] as unknown[], skipped: [] as unknown[], errors: [] as string[] };

    // Planning check
    const projects = await prisma.agentProject.findMany({
      where: { agentBotId: { not: null } },
      select: { id: true, name: true, contextPrompt: true, agentBotId: true },
    });

    // TASK-1329: one fresh roster read decides both phases; inactive bots get neither.
    const roster = await listBots({ fresh: true });
    const isDispatchable = dispatchableBots(roster);

    // Loaded before any claim, so a registry outage claims nothing (TASK-1433).
    const planningTemplate = projects.length ? await loadPlanningTemplate(llmUrl) : null;
    if (projects.length && !planningTemplate) result.errors.push(`Planning skipped: could not load the ${PLANNING_PROMPT_KEY} prompt`);

    let nudgeCount = 0;
    for (const project of projects) {
      if (!planningTemplate) break;
      if (nudgeCount >= MAX_PLANNING_NUDGES_PER_RUN || !project.agentBotId) continue;
      if (!isDispatchable(project.agentBotId)) { result.skipped.push({ botId: project.agentBotId, reason: "inactive" }); continue; }
      try {
        let activePm = await taskStore.findActivePlanningTask(project.agentBotId);
        if (activePm && await reconcileTaskDispatchDelivery(activePm.id)) {
          activePm = await taskStore.findActivePlanningTask(project.agentBotId);
        }
        if (activePm) { result.skipped.push({ botId: project.agentBotId, reason: "already_working", activeTaskId: activePm.id }); continue; }

        const recentNudge = await taskStore.findRecentPlanningNudge(project.id, new Date(Date.now() - PLANNING_COOLDOWN_MS));
        if (recentNudge) { result.skipped.push({ botId: project.agentBotId, reason: "cooldown" }); continue; }

        const candidates = await taskStore.findUnplannedTasks(project.id);
        if (candidates.length === 0) continue;

        const planningTriggerMessageId = await recordCronAdmissionIntent({
          mode: "planning", botId: project.agentBotId, userId: "cron-project-manager",
          projectId: project.id, taskIds: candidates.map((t) => t.id),
        });
        // Claim under each row lock, all or none: a task someone moved on
        // since the read (no longer awaiting a spec here) is skipped.
        const planner = project.agentBotId;
        const claimed = new Set(await TaskUpdateHandler.run(CRON_PM_ACTOR, (ctx) => ctx.writeStatuses(candidates.map((t) => claims.planningClaim(t.id, project.id, planner, planningTriggerMessageId)))));
        const unplannedTasks = candidates.filter((t) => claimed.has(t.id));
        if (unplannedTasks.length === 0) { result.skipped.push({ botId: project.agentBotId, reason: "moved_on" }); continue; }

        const taskLines = unplannedTasks.map((t, i) =>
          `${i + 1}. ${t.shortId}: ${t.title} — PATCH ${buildDispatchUrl(origin, `/api/tasks/tasks/${t.id}`)}\n   Description: ${t.description?.trim() || "(none)"}`,
        ).join("\n");

        const planningMessage = renderPlanningMessage(planningTemplate, {
          projectName: project.name, taskLines, projectContext: project.contextPrompt,
        });
        const releasePlanning = () => TaskUpdateHandler.run(CRON_PM_ACTOR, (ctx) => ctx.writeStatuses(unplannedTasks.map((t) => ({
          ...claims.planningRelease(t.id, planner),
          guard: { status: "PLANNING", agentBotId: planner, dispatchClaimId: planningTriggerMessageId },
        }))));
        if (!(await taskDispatchAdmissionCurrent(unplannedTasks[0].id, planner, planningTriggerMessageId))) {
          await releasePlanning();
          continue;
        }
        const submission = await submitTaskDispatchDelivery(llmUrl, {
          botId: planner, userId: "cron-project-manager", triggerMessageId: planningTriggerMessageId,
          message: planningMessage, origin: "cron-planning", projectId: project.id,
        });
        if (submission.kind === "queued") {
          for (const task of unplannedTasks) await recordQueuedTaskDispatch(task.id, { ...submission.receipt, claimId: planningTriggerMessageId });
        } else if (submission.kind === "uncertain") {
          result.errors.push(`Planning nudge outcome uncertain for ${project.name}: ${submission.reason}; inspect intent ${planningTriggerMessageId} before retrying.`);
          continue;
        } else if (submission.kind === "rejected") {
          result.errors.push(`Planning nudge failed for ${project.name}: ${submission.reason}`);
          await releasePlanning(); // Undo the claims still held; anything done since stands.
          continue;
        } else {
          // A chat-bot planner: one synchronous completion under the same trigger.
          for (const task of unplannedTasks) await recordTaskDispatchChatFallback(task.id, planningTriggerMessageId);
          const res = await fetch(`${llmUrl}/v1/chat/completions`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              messages: [{ role: "user", content: planningMessage }],
              bot_id: planner, user: "cron-project-manager", stream: false,
              user_message_id: planningTriggerMessageId,
              augment_memory: false, include_summaries: false,
            }),
            signal: AbortSignal.timeout(120_000),
          });
          if (res.status !== 200) {
            if (res.ok || isAmbiguousCompletionStatus(res.status)) {
              result.errors.push(`Planning nudge outcome uncertain for ${project.name}: ${res.status}; inspect before retrying.`);
            } else {
              result.errors.push(`Planning nudge failed for ${project.name}: ${res.status}`);
              await releasePlanning();
            }
            continue;
          }
        }
        result.actions.push({ type: "planning_nudge", projectId: project.id, botId: project.agentBotId, taskCount: unplannedTasks.length });
        nudgeCount++;
      } catch (err) {
        result.errors.push(`Planning error for ${project.name}: ${publicErrorText(err, "pm-cron planning", String(err))}`);
      }
    }

    // Auto-dispatch
    const agentBots = cronAgentBots(roster).map((bot) => ({ id: bot.slug, name: bot.name || bot.slug }));

    let dispatchCount = 0;
    for (const bot of agentBots) {
      if (dispatchCount >= MAX_DISPATCHES_PER_RUN) break;
      if (!isDispatchable(bot.id)) { result.skipped.push({ botId: bot.id, reason: "inactive" }); continue; }
      try {
        let activeTask = await taskStore.findActiveDispatchTask(bot.id);
        // A queued dispatch whose delivery died must not pin the bot forever.
        if (activeTask && await reconcileTaskDispatchDelivery(activeTask.id)) {
          activeTask = await taskStore.findActiveDispatchTask(bot.id);
        }
        if (activeTask) { result.skipped.push({ botId: bot.id, reason: "already_working", activeTaskId: activeTask.id }); continue; }

        const candidates = await taskStore.findDispatchCandidates();
        if (candidates.length === 0) break;

        candidates.sort((a, b) => {
          const pa = PRIORITY_ORDER[a.priority] ?? 99;
          const pb = PRIORITY_ORDER[b.priority] ?? 99;
          if (pa !== pb) return pa - pb;
          return a.updatedAt.getTime() - b.updatedAt.getTime();
        });

        const pmProject = await prisma.agentProject.findFirst({ where: { agentBotId: bot.id }, select: { id: true } });
        let chosen = candidates[0];
        if (pmProject) {
          const sameProject = candidates.find((c_) => c_.projectId === pmProject.id);
          if (sameProject) chosen = sameProject;
        }

        const dispatchTriggerMessageId = await recordCronAdmissionIntent({
          mode: "dispatch", botId: bot.id, userId: "cron-project-manager",
          taskId: chosen.id, projectId: chosen.projectId ?? undefined, taskIds: [chosen.id],
        });
        // Skip a candidate someone changed since it was listed.
        const claimed = await TaskUpdateHandler.run(CRON_PM_ACTOR, (ctx) => ctx.writeStatus(claims.cronDispatchClaim(chosen.id, bot.id, dispatchTriggerMessageId)));
        if (!claimed) continue;

        const task = await taskStore.getDispatchTask(chosen.id);
        if (!task) continue;

        let projectContext: string | undefined;
        if (task.project) {
          const proj = await prisma.agentProject.findUnique({ where: { id: task.project.id }, select: { contextPrompt: true } });
          if (proj) projectContext = proj.contextPrompt || undefined;
        }

        const releaseDispatch = () => TaskUpdateHandler.run(CRON_PM_ACTOR, (ctx) => ctx.writeStatus({
          ...claims.dispatchRelease(chosen.id),
          guard: { status: "IN_PROGRESS", agentBotId: bot.id, dispatchClaimId: dispatchTriggerMessageId },
        }));
        const message = await buildDispatchPrompt({ task, projectContext, origin, llmUrl });
        if (message === null) {
          // No template, no dispatch: release the claim so the next run retries.
          result.errors.push(`Auto-dispatch for ${chosen.shortId} → ${bot.id}: could not load the agents.task_execution prompt`);
          await releaseDispatch();
          continue;
        }
        // The task's own thread, as manual dispatch uses: reused or born archived.
        let sessionId: string;
        try {
          ({ sessionId } = await resolveTaskDispatchSession({ taskId: chosen.id, botId: bot.id, userId: "cron-project-manager", llmUrl }));
        } catch (err) {
          result.errors.push(`Auto-dispatch for ${chosen.shortId} → ${bot.id}: task session unavailable: ${err instanceof Error ? err.message : String(err)}`);
          await releaseDispatch();
          continue;
        }
        try {
          await upsertTaskAssociation({
            taskRef: chosen.id, sessionId, botId: bot.id, userId: "cron-project-manager", source: "DISPATCH",
            turn: { triggerMessageId: dispatchTriggerMessageId, source: "DISPATCH" },
          });
        } catch (err) {
          // A thread bound to another (bot, user) must never take the turn.
          if (err instanceof TaskConversationStoreError && err.code === "ASSOCIATION_CONFLICT") {
            result.errors.push(`Auto-dispatch for ${chosen.shortId} → ${bot.id}: task session association conflict: ${err.message}`);
            await releaseDispatch();
            continue;
          }
          console.warn("[cron] Failed to persist DISPATCH association (continuing without it):", err);
        }

        if (!(await taskDispatchAdmissionCurrent(chosen.id, bot.id, dispatchTriggerMessageId))) {
          await releaseDispatch();
          continue;
        }
        // One user turn: agent turns never see role=system (TASK-1423).
        const submission = await submitTaskDispatchDelivery(llmUrl, {
          botId: bot.id, userId: "cron-project-manager", triggerMessageId: dispatchTriggerMessageId,
          message, origin: "cron-dispatch", sessionId,
          taskShortId: chosen.shortId, projectId: chosen.projectId ?? undefined,
        });
        if (submission.kind === "uncertain") {
          result.errors.push(`Auto-dispatch outcome uncertain for ${chosen.shortId} → ${bot.id}: ${submission.reason}; inspect intent ${dispatchTriggerMessageId} before retrying.`);
          continue;
        }
        if (submission.kind !== "queued") {
          // Cron dispatches agent bots only; a chat bot here is refused, not run.
          const reason = submission.kind === "rejected" ? submission.reason : "not an agent bot";
          result.errors.push(`Auto-dispatch failed for ${chosen.shortId} → ${bot.id}: ${reason}`);
          await releaseDispatch();
          continue;
        }
        await recordQueuedTaskDispatch(chosen.id, { ...submission.receipt, claimId: dispatchTriggerMessageId });
        result.actions.push({ type: "auto_dispatch_queued", taskId: chosen.id, taskShortId: chosen.shortId, botId: bot.id });
        dispatchCount++;
      } catch (err) {
        result.errors.push(`Auto-dispatch error for ${bot.id}: ${publicErrorText(err, "pm-cron dispatch", String(err))}`);
      }
    }

    if (result.errors.length > 0) result.ok = false;
    return c.json(result);
  } catch (err) {
    return c.json({ ok: false, error: publicErrorText(err, "pm-cron", String(err)) }, 500);
  } finally {
    cronRunning = false;
  }
});
