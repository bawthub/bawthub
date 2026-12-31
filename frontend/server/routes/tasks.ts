/**
 * Agent task & project Prisma routes — ported from src/app/api/tasks/.
 *
 * Task CRUD and steps register via task-records; remaining groups live here:
 *   Tasks:        GET/POST /api/tasks/tasks, GET/PATCH/DELETE /api/tasks/tasks/:id
 *   Steps:        POST /api/tasks/tasks/:id/steps, PATCH/DELETE .../steps/:stepId
 *                 PUT/PATCH/DELETE /api/tasks/tasks/:id/steps (bulk replace/update/delete)
 *   Dispatch:     POST /api/tasks/tasks/:id/dispatch, .../dispatch/prompt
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
 *   Docs:         GET /api/tasks/docs
 *   Fleet:        GET /api/tasks/fleet, GET /api/tasks/refs (task-fleet)
 */

import { readImageLabels } from "@/lib/taskImageLabels";
import { Hono, type Context } from "hono";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { resolveLlmUrl } from "../lib/llmUrl";
import { resolveActor } from "../lib/agentActivity";
import { verifiedServiceCaller } from "../lib/identity/serviceCaller";
import { boundUser } from "../lib/identity/requestUser";
import * as taskStore from "../lib/taskStore";
import { mergeReorder } from "../lib/taskReorder";
import { readGridJson } from "../lib/taskGridRows";
import { readBoardRows } from "../lib/taskBoardRows";
import { readClock } from "../lib/taskWrites/taskChange";
import { TaskUpdateHandler, claims } from "../lib/taskWrites/handler";
import { publishProjectChanged } from "../lib/taskWrites/publish";
// Importing taskEmbeddings at boot registers nudgeTaskEmbeddings() on the
// afterTaskWrite hook (TASK-417 join point) as a module-load side effect.
import { searchTasksSemantic, backfillTaskEmbeddings, reconcileTaskEmbeddings } from "../lib/taskEmbeddings";
import {
  ensureDependencyTargetsExist,
  hasDependencyCycle,
} from "../lib/dependencyUtils";
import { getBotDefaultModel } from "../lib/botInfo";
import { canDispatchTo, INACTIVE_DISPATCH_ERROR } from "../lib/dispatchEligibility";
import { normalizeDispatchOrigin, resolveDispatchOrigin } from "../lib/dispatchOrigin";
import {
  fetchPromptTemplate,
  renderTaskPromptTemplate,
} from "../lib/taskPromptTemplate";
import { dispatchTaskToLlmBawt, previewDispatchPrompt } from "../lib/taskDispatchService";
import { settlePendingHandoff, withdrawStaleDelivery } from "../lib/taskHandoff";
import { recordSpecApprovals } from "../lib/playgroundTasks";
import { DISPATCH_MODES, type DispatchMode } from "@/lib/wire/tasks";
import { recordQueuedTaskDispatch } from "../lib/taskDispatchDelivery";
import { boardQueryOf, buildBoardView, buildFinishedView, finishedCursorOf } from "../lib/taskBoardView";
import { formatTaskAttachments } from "@/lib/taskAttachmentUrls";
import { completeTaskRegeneration, parseTaskPlan, TaskRegenerationError } from "../lib/taskRegeneration";
import { OUTCOME_FIELD_RULE } from "@/lib/taskOutcome";
import type { AppEnv } from "../lib/env";
import { parseProjectFields } from "../lib/taskFields";
import { registerTaskRecordRoutes } from "./task-records";
import { registerTaskFocusRoutes } from "./task-focus";
import { registerTaskArchiveRoutes } from "./task-archive";
import { registerTaskFleetRoutes } from "./task-fleet";
import { registerTaskHomeRoutes } from "./task-home";
import { publicErrorText } from "../lib/publicError";
import { decodeActivityCursor, encodeActivityCursor } from "../lib/activityCursor";
import { requestedCoordinator } from "../lib/taskCoordinator";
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

/** The mode and note of a dispatch body, or what is wrong with them. */
function dispatchRequest(body: Record<string, unknown>): { mode: DispatchMode; note?: string } | { error: string } {
  const mode = body.mode === undefined ? "execute" : body.mode;
  if (!DISPATCH_MODES.includes(mode as DispatchMode)) return { error: `mode must be one of ${DISPATCH_MODES.join(", ")}` };
  if (body.note !== undefined && typeof body.note !== "string") return { error: "note must be text" };
  const note = (body.note as string | undefined)?.trim() || undefined;
  if (mode === "review" && !note) return { error: "A review needs a note with the feedback" };
  return { mode: mode as DispatchMode, note };
}

const dispatchFallbackOrigin = (c: Context) =>
  process.env.AGENT_ORIGIN || c.req.header("origin") || "http://localhost:3000";

/**
 * Start a bot on a task: { botId, mode: execute|plan|review, note,
 * freshContext, reopen }. The one way in for every button. Answers once the
 * bot has the message; a send that definitely failed is a 502 with the
 * reason: finished work is back as it was, and an open task reads FAILED with
 * the answer it had.
 */
taskRoutes.post("/api/tasks/tasks/:id/dispatch", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json() as Record<string, unknown>;
  const { botId, userId } = body as { botId: string; userId?: string };

  if (!botId) return c.json({ error: "botId is required" }, 400);
  const request = dispatchRequest(body);
  if ("error" in request) return c.json({ error: request.error }, 400);
  const { mode, note } = request;

  // TASK-1337: dispatch runs as the request's user; a body userId may only confirm it.
  const dispatchUserId = boundUser(c, userId);
  if (dispatchUserId instanceof Response) return dispatchUserId;

  // TASK-1329: inactive (or unknown) bots take no dispatched work; refused before the claim.
  if (!(await canDispatchTo(botId))) return c.json({ error: INACTIVE_DISPATCH_ERROR, code: "bot_inactive" }, 400);

  const existing = await taskStore.getTaskById(id);
  if (!existing) return c.json({ error: "Task not found" }, 404);

  const dispatchedModel = await getBotDefaultModel(botId).catch(() => null);

  const coordinator = await requestedCoordinator(undefined, true, null);

  // The claim and its task.dispatched audit commit together; the project is
  // bumped after the commit, before the publish. Only a person may run
  // finished work again or dispatch a BUG task (the PATCH BUG lock).
  const actor = resolveActor(c);
  const byPerson = actor.actorType === "user";
  // Carry this attempt's identity, not a clock or physical row version.
  // Re-dispatch and lifecycle edits invalidate it; embedding maintenance does not.
  const claimed = await TaskUpdateHandler.run(actor, async (ctx) => {
    const before = await claims.readClaimedFrom(ctx.tx, id);
    if (!(await ctx.writeStatus({
      ...claims.dispatchClaim(id, botId, dispatchedModel, { mode, allowBug: byPerson, reopen: byPerson && body.reopen === true }),
      coordinator: coordinator.ok ? coordinator.request : undefined,
    }))) return null;
    const { dispatchClaimId } = await ctx.tx.agentTask.findUniqueOrThrow({ where: { id }, select: { dispatchClaimId: true } });
    await ctx.record({
      type: "task.dispatched", taskId: id, projectId: existing.projectId,
      // replacedAnswer: a delivery that dies later puts the answer back.
      meta: { botId, userId: dispatchUserId, mode, triggerMessageId: dispatchClaimId, ...(before.response?.trim() ? { replacedAnswer: true } : {}) },
    });
    // This message is the bot's one message (TASK-3969): no waiting handoff follows it.
    await settlePendingHandoff(ctx, id, botId);
    ctx.touchProjects(existing.projectId);
    return dispatchClaimId ? { claimId: dispatchClaimId, before } : null;
  });
  if (!claimed) {
    return c.json({ error: `Task is ${existing.status} and cannot be dispatched`, code: "task_not_dispatchable" }, 409);
  }
  const { claimId, before } = claimed;
  // Out of REVIEW: a design spec it was asking about is settled (TASK-4547).
  await recordSpecApprovals(c, existing, { ...existing, status: mode === "plan" ? "PLANNING" : "IN_PROGRESS" });
  // Nor does one already sent that the bot hasn't started.
  await withdrawStaleDelivery(id, botId).catch((err) => {
    console.error("[dispatch] earlier delivery withdrawal failed", { taskId: id, botId, err });
  });

  // TASK-702: session/turn resolution, prompt assembly, association writes
  // and status transitions live in `lib/taskDispatchService.ts`; this route
  // validates, claims, delegates and reports.
  let answering!: () => void;
  const answerStarted = new Promise<null>((resolve) => { answering = () => resolve(null); });
  const run = dispatchTaskToLlmBawt({
    taskId: id,
    botId,
    claimId,
    userId: dispatchUserId,
    mode,
    note,
    before,
    freshContext: body.freshContext === true,
    fallbackOrigin: dispatchFallbackOrigin(c),
    onAnswering: answering,
    onQueued: async (outcome) => {
      if (!outcome.deliveryId || !outcome.triggerMessageId) throw new Error("Queued dispatch lacks exact identity");
      await recordQueuedTaskDispatch(id, {
        deliveryId: outcome.deliveryId, triggerMessageId: outcome.triggerMessageId,
        botId, userId: dispatchUserId, status: "queued", origin: mode === "plan" ? "plan" : "manual", claimId,
      });
    },
  }).catch((err): null => {
    // The service handles the known failures by marking the task FAILED. After
    // anything else the send's outcome is unknown; reading the card settles it.
    console.error("[dispatch] Unhandled dispatch orchestrator failure:", err);
    return null;
  });
  const outcome = await Promise.race([run, answerStarted]);
  if (outcome?.status === "failed") {
    return c.json({ error: outcome.reason ?? "Dispatch failed", code: "dispatch_failed" }, 502);
  }
  return c.json({ ok: true, status: "dispatched" });
});

// The prompt that dispatch would send, unsent: { mode, note }.
taskRoutes.post("/api/tasks/tasks/:id/dispatch/prompt", async (c) => {
  const request = dispatchRequest(await c.req.json() as Record<string, unknown>);
  if ("error" in request) return c.json({ error: request.error }, 400);
  const task = await taskStore.getDispatchTask(c.req.param("id"));
  if (!task) return c.json({ error: "Task not found" }, 404);
  const prompt = await previewDispatchPrompt({ task, ...request, fallbackOrigin: dispatchFallbackOrigin(c) });
  if (prompt === null) return c.json({ error: "Could not load the prompt from llm-bawt" }, 502);
  return c.json({ prompt });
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

    const plan = parseTaskPlan(text);

    // Audited as task.regenerated.
    const updated = await TaskUpdateHandler.run(resolveActor(c), (ctx) => ctx.regenerateTask(taskId, plan.title ?? task.title, plan.steps));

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
  await TaskUpdateHandler.run({ actorType: "system", actorId: "task-chain" }, (ctx) =>
    ctx.record({ type, taskId: task.id, projectId: task.projectId, meta }));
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
  const projects = await prisma.agentProject.findMany({
    orderBy: { updatedAt: "desc" },
    include: { _count: { select: { tasks: true } } },
  });
  return c.json(projects);
});

taskRoutes.post("/api/tasks/projects", async (c) => {
  const fields = parseProjectFields(await c.req.json(), "create");
  if (!fields.ok) return c.json({ error: fields.error }, 400);
  const { name = "", description, contextPrompt, color, icon, agentBotId } = fields.value;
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
  const fields = parseProjectFields(await c.req.json(), "edit");
  if (!fields.ok) return c.json({ error: fields.error }, 400);
  // Prisma leaves a column alone when its value is undefined.
  const project = await prisma.agentProject.update({ where: { id }, data: fields.value });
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
  // Stamped before the read: a task_changed event stamped later may hold a
  // newer row than this snapshot, and the client then keeps the event's.
  const at = await readClock();
  const { tasks, total } = await readGridJson(prisma, { includeDeleted });
  return c.body(`{"tasks":${tasks},"total":${total},"at":${at}}`, 200, { "Content-Type": "application/json" });
});

// TASK-4931: the labels in use, most used first, for the pickers and `label:` suggestions.
taskRoutes.get("/api/tasks/labels", async (c) => c.json({ labels: await taskStore.listLabels() }));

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
    const now = cursor?.nowMs ?? Date.now();
    const finished = buildFinishedView(await readBoardRows(prisma, parsed.scope, now, "finished"), parsed.scope, now, parsed.limit, cursor);
    return "error" in finished ? c.json(finished, 409) : c.json(finished);
  }
  const now = Date.now();
  const tasks = await readBoardRows(prisma, parsed.scope, now, parsed.rows);
  return c.json(buildBoardView(tasks, parsed.scope, now, parsed.limit, parsed.rows));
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

  const DOCS_TEMPLATE = `# Task System\n\nBase: {origin}\n\n## Status Lifecycle\n\nTasks: QUEUED → PLANNING → REFINED → IN_PROGRESS → REVIEW → COMPLETED\nSteps: PENDING → RUNNING → COMPLETED | FAILED | SKIPPED\n\nCRITICAL: The agent doing the work sets the task to \`REVIEW\` when done —\nnever \`COMPLETED\` on its own work. Closure:\n- The app tells the card's coordinator once; it checks the work and closes it to\n  \`COMPLETED\`, or sends it back. Don't message it as well.\n- Only a step the user alone can take (their hands, login or decision) moves a\n  card to \`NEEDS_USER\`, with checkLinks saying where and for what.\nSteps are owned by agents — set them to \`COMPLETED\` / \`FAILED\` / \`SKIPPED\`\nas you work.\n\n## Endpoints\n\nTasks: GET|POST {origin}/api/tasks/tasks\nTask: GET|PATCH|DELETE {origin}/api/tasks/tasks/{id}\nSteps: POST {origin}/api/tasks/tasks/{id}/steps\nStep: PATCH|DELETE {origin}/api/tasks/tasks/{id}/steps/{stepId}\nProjects: GET|POST {origin}/api/tasks/projects\nProject: GET|PATCH|DELETE {origin}/api/tasks/projects/{id}\nContext: GET {origin}/api/tasks/projects/{id}/context\nActivity: GET {origin}/api/tasks/activity\n\n## Working a Task\n\n1. PATCH task: {"status": "IN_PROGRESS", "modelId": "your-model"}\n2. For each step: PATCH step {"status": "RUNNING"} then {"status": "COMPLETED", "output": "..."}\n3. PATCH task: {"status": "REVIEW", "response": "summary of work", "outcome": "plain-language behavior change delivered"}\n   ${OUTCOME_FIELD_RULE}\n   checkLinks is required for NEEDS_USER: [{"label": "where", "path": "/app-relative/path", "steps": ["what to do"]}], the pages to open (no host), each with 1-4 plain steps. Open each one yourself first.\n   If failed: {"status": "FAILED", "response": "what went wrong"}{task_section}`;

  const llmUrl = await resolveLlmUrl();
  const template = await fetchPromptTemplate("agents.docs", llmUrl);
  const body = renderTaskPromptTemplate(template || DOCS_TEMPLATE, {
    origin,
    task_section: taskSection,
  });

  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
});
