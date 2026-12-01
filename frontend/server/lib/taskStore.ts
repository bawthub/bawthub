/**
 * Task reads (TASK-433). Every task and step WRITE goes through the task
 * write handler (taskWrites/handler.ts, TASK-1396); this module only reads.
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { taskWhere } from "./taskLookup";
import { taskFullArgs, type TaskFull } from "./taskShapes";
import { compareTaskSearchMatches } from "./taskTextSearch";

export type { TaskFull } from "./taskShapes";

const stepsAscInclude = { steps: { orderBy: { orderIndex: "asc" as const } } };

// ═══════════════════════════════════════════════════════════════════════
// READS
// ═══════════════════════════════════════════════════════════════════════

/** List tasks + total count for a where/order/paging combo (GET /tasks). */
export async function listTasksWithTotal(params: {
  where: Prisma.AgentTaskWhereInput;
  orderBy: Prisma.AgentTaskOrderByWithRelationInput[];
  take: number;
  skip: number;
}): Promise<{ tasks: TaskFull[]; total: number }> {
  const [tasks, total] = await Promise.all([
    prisma.agentTask.findMany({
      where: params.where,
      orderBy: params.orderBy,
      include: taskFullArgs.include,
      take: params.take,
      skip: params.skip,
    }),
    prisma.agentTask.count({ where: params.where }),
  ]);
  return { tasks, total };
}

/**
 * List tasks matching a text query in relevance order (GET /tasks
 * ?q=…&sort=relevance, TASK-1592). Postgres can't order by the title tiers
 * through Prisma, so this ranks the narrow match set (id, shortId, title,
 * updatedAt) in compareTaskSearchMatches, then loads full rows for the page.
 * `where` must already include the query's taskTextSearchOr clause.
 */
export async function listTasksByRelevance(params: {
  where: Prisma.AgentTaskWhereInput;
  query: string;
  take: number;
  skip: number;
}): Promise<{ tasks: TaskFull[]; total: number }> {
  const matches = await prisma.agentTask.findMany({
    where: params.where,
    select: { id: true, shortId: true, title: true, updatedAt: true },
  });
  matches.sort(compareTaskSearchMatches(params.query));
  const pageIds = matches.slice(params.skip, params.skip + params.take).map((t) => t.id);
  if (pageIds.length === 0) return { tasks: [], total: matches.length };
  const rows = await prisma.agentTask.findMany({
    where: { AND: [params.where, { id: { in: pageIds } }] },
    include: taskFullArgs.include,
  });
  const byId = new Map(rows.map((t) => [t.id, t]));
  // A row that stopped matching between the two reads is dropped, not shown stale.
  const tasks = pageIds.flatMap((id) => byId.get(id) ?? []);
  return { tasks, total: matches.length };
}

/** Full task by ref (id or shortId) — GET /tasks/:id. */
export function getTaskFull(ref: string): Promise<TaskFull | null> {
  return prisma.agentTask.findUnique({
    where: taskWhere(ref),
    include: taskFullArgs.include,
  });
}

/** Minimal task state needed by the PATCH handler's pre-flight checks. */
export function getTaskPatchState(ref: string) {
  return prisma.agentTask.findUnique({
    where: taskWhere(ref),
    select: { id: true, projectId: true, status: true, blockedReason: true, checkLinks: true, agentBotId: true, position: true },
  });
}

/**
 * REVIEW-transition guard (TASK-465). REVIEW means "a bot finished work and a
 * human should approve it," so entering REVIEW with no assigned bot is logically
 * invalid (it produces orphaned "UNASSIGNED / AWAITING REVIEW" cards in Relay).
 *
 * Given the current stored status/bot and the incoming PATCH fields, returns
 * true when the PATCH would move the task INTO REVIEW (status changes to REVIEW)
 * with no effective assigned bot — where the effective bot is the incoming
 * `agentBotId` (if present in the body) ?? the bot already on the task. Only
 * REVIEW is gated; FAILED and every other transition pass regardless.
 */
export function reviewTransitionMissingBot(
  current: { status: string; agentBotId: string | null },
  incoming: { status?: unknown; agentBotId?: unknown },
): boolean {
  if (incoming.status !== "REVIEW" || incoming.status === current.status) return false;
  const effectiveBotId =
    incoming.agentBotId !== undefined ? incoming.agentBotId : current.agentBotId;
  return effectiveBotId === null || effectiveBotId === undefined || effectiveBotId === "";
}

/** Minimal task state needed by the DELETE handler. */
export function getTaskDeleteState(ref: string) {
  return prisma.agentTask.findUnique({
    where: taskWhere(ref),
    select: { id: true, shortId: true, title: true, projectId: true, status: true },
  });
}

/** Resolve a ref to its id only (dependency endpoints). */
export function getTaskIdByRef(ref: string) {
  return prisma.agentTask.findUnique({ where: taskWhere(ref), select: { id: true } });
}

/** Full scalar task by primary id (dispatch existence + projectId lookup). */
export function getTaskById(id: string) {
  return prisma.agentTask.findUnique({ where: { id } });
}

/** Task + ordered steps (promote endpoint). */
export function getTaskWithSteps(ref: string) {
  return prisma.agentTask.findUnique({
    where: taskWhere(ref),
    include: stepsAscInclude,
  });
}

/** Task + project planning context (regenerate endpoint). */
export function getTaskWithProject(ref: string) {
  return prisma.agentTask.findUnique({
    where: taskWhere(ref),
    include: { project: { select: { id: true, name: true, contextPrompt: true } } },
  });
}

/** Task + project + steps needed to build a dispatch/execution prompt. */
export function getDispatchTask(id: string) {
  return prisma.agentTask.findUnique({
    where: { id },
    include: {
      project: { select: { id: true, name: true } },
      steps: {
        orderBy: { orderIndex: "asc" },
        select: { id: true, title: true, type: true, status: true },
      },
    },
  });
}

/** Grid rows: task scalars + counts + step statuses. */
/** What a grid/board row includes; TASK-1679's archive-all rereads locked rows with it. */
export const GRID_TASK_INCLUDE = {
  project: true,
  steps: { select: { status: true } },
  _count: {
    select: { steps: true, dependsOn: true, dependedOnBy: true, activities: true, uploads: true },
  },
} satisfies Prisma.AgentTaskInclude;

export function listGridTasks(includeDeleted: boolean) {
  return prisma.agentTask.findMany({
    where: includeDeleted ? {} : { status: { not: "DELETED" } },
    orderBy: [{ updatedAt: "desc" }],
    include: {
      ...GRID_TASK_INCLUDE,
      activities: {
        where: { type: "task.status_changed" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 1,
        select: { createdAt: true, meta: true },
      },
    },
  });
}

/**
 * TASK-1346: ids of non-deleted tasks whose full description or response
 * contains `query` (case-insensitive). Grid rows carry only excerpts of those
 * two fields, so All Tasks search asks for the deep matches here. Uncapped:
 * the grid filters these ids by project/status/time afterwards, so a cap
 * would drop valid older hits. Ids only, so the answer stays small.
 */
export async function findTaskIdsByText(query: string): Promise<string[]> {
  const rows = await prisma.agentTask.findMany({
    where: {
      status: { not: "DELETED" },
      OR: [
        { description: { contains: query, mode: "insensitive" } },
        { response: { contains: query, mode: "insensitive" } },
      ],
    },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

/** Task detail for the agent docs endpoint (accepts shortId or id). */
export function getDocsTask(taskId: string) {
  return prisma.agentTask.findFirst({
    where: taskId.startsWith("TASK-") ? { shortId: taskId } : { id: taskId },
    include: {
      project: { select: { name: true, contextPrompt: true } },
      steps: { orderBy: { orderIndex: "asc" } },
    },
  });
}

// ── Cron reads ──

/** A bot's currently-active planning/in-progress task, if any. */
export function findActivePlanningTask(agentBotId: string) {
  return prisma.agentTask.findFirst({
    where: { agentBotId, status: { in: ["PLANNING", "IN_PROGRESS"] } },
    select: { id: true },
  });
}

/** A recent PLANNING nudge for a project inside the cooldown window. */
export function findRecentPlanningNudge(projectId: string, since: Date) {
  return prisma.agentTask.findFirst({
    where: { projectId, status: "PLANNING", updatedAt: { gte: since } },
    select: { id: true },
  });
}

/**
 * A project's tasks awaiting a planning spec: what the cron planning nudge reads and claims.
 * A Google import still waiting on its route is not plannable yet (its bot/project may change).
 */
export function unplannedWhere(projectId: string): Prisma.AgentTaskWhereInput {
  return {
    projectId, planned: false, status: { in: ["QUEUED", "PLANNING"] },
    // Null-safe: a NOT over nullable columns would also hide links routed before this field existed.
    // A ROUTING delivery hold is only ever set together with routeState PENDING.
    OR: [
      { googleTaskLink: { is: null } },
      { googleTaskLink: { is: { OR: [{ routeState: null }, { routeState: { not: "PENDING" } }] } } },
    ],
  };
}

export function findUnplannedTasks(projectId: string) {
  return prisma.agentTask.findMany({
    where: unplannedWhere(projectId),
    select: { id: true, shortId: true, title: true, description: true },
    orderBy: { createdAt: "asc" },
  });
}

/** Distinct bot ids that own non-deleted tasks (dispatch fallback pool). */
export function findTaskBotIds() {
  return prisma.agentTask.findMany({
    where: { agentBotId: { not: null }, status: { not: "DELETED" } },
    select: { agentBotId: true },
    distinct: ["agentBotId"],
  });
}

/** A bot's active in-progress/planning task (cron auto-dispatch guard). */
export function findActiveDispatchTask(agentBotId: string) {
  return prisma.agentTask.findFirst({
    where: { agentBotId, status: { in: ["IN_PROGRESS", "PLANNING"] } },
    select: { id: true },
  });
}

/** Planned, queued candidates for auto-dispatch (cron). */
export function findDispatchCandidates() {
  return prisma.agentTask.findMany({
    where: { status: "QUEUED", planned: true },
    select: { id: true, shortId: true, title: true, priority: true, updatedAt: true, projectId: true },
    orderBy: [{ updatedAt: "asc" }],
    take: 20,
  });
}

/** Verify a candidate reorder set all belongs to a project (reorder guard). */
export function findProjectTasksByIds(projectId: string, ids: string[]) {
  return prisma.agentTask.findMany({
    where: { projectId, id: { in: ids }, status: { not: "DELETED" } },
    select: { id: true },
  });
}

/** Every live task id in a project, in its displayed order (position, newest first on ties). */
export async function findProjectTaskOrder(projectId: string): Promise<string[]> {
  const rows = await prisma.agentTask.findMany({
    where: { projectId, status: { not: "DELETED" } },
    orderBy: [{ position: "asc" }, { createdAt: "desc" }],
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

/** Max position within a project (append target for a new task). */
export async function getMaxTaskPosition(projectId: string): Promise<number> {
  const maxPos = await prisma.agentTask.aggregate({
    where: { projectId },
    _max: { position: true },
  });
  return maxPos._max.position ?? -1;
}
