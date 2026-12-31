/**
 * Task reads (TASK-433). Every task and step WRITE goes through the task
 * write handler (taskWrites/handler.ts, TASK-1396); this module only reads.
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { STATUS_SINCE } from "./taskGridRows";
import { taskWhere } from "./taskLookup";
import { taskFullArgs, type TaskFull } from "./taskShapes";
import { normalizeLabel, parseLabelQuery, type LabelCount } from "@/lib/taskLabels";
import { compareTaskSearchMatches, taskTextSearchOr } from "./taskTextSearch";

export type { TaskFull } from "./taskShapes";

const stepsAscInclude = { steps: { orderBy: { orderIndex: "asc" as const } } };

// ═══════════════════════════════════════════════════════════════════════
// READS
// ═══════════════════════════════════════════════════════════════════════

/** Every label on a task that isn't deleted, most used first. */
export function listLabels(): Promise<LabelCount[]> {
  return prisma.$queryRaw<LabelCount[]>`
    SELECT label, count(*)::int AS "count"
    FROM "AgentTask" t CROSS JOIN LATERAL unnest(t."labels") AS label
    WHERE t."status" <> 'DELETED'
    GROUP BY label ORDER BY count(*) DESC, label`;
}

/** What a search box's text asks for: its `label:` terms, and the rest anywhere in a task's text or label names. */
export async function taskSearchWhere(query: string): Promise<{ where: Prisma.AgentTaskWhereInput; text: string }> {
  const { labels, text } = parseLabelQuery(query);
  const word = normalizeLabel(text);
  const named = word ? (await listLabels()).flatMap(({ label }) => (label.includes(word) ? [label] : [])) : [];
  return {
    text,
    where: {
      ...(labels.length > 0 && { labels: { hasEvery: labels } }),
      ...(text && { OR: taskTextSearchOr(text, named) }),
    },
  };
}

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

/** When the task entered its current status, as the board tells it; null when that isn't recorded. */
export async function getStatusSince(taskId: string): Promise<Date | null> {
  const [row] = await prisma.$queryRaw<{ since: Date | null }[]>`
    SELECT ${STATUS_SINCE} AS since FROM "AgentTask" t WHERE t."id" = ${taskId}`;
  return row?.since ?? null;
}

/** Minimal task state needed by the PATCH handler's pre-flight checks. */
export function getTaskPatchState(ref: string) {
  return prisma.agentTask.findUnique({
    where: taskWhere(ref),
    select: { id: true, projectId: true, status: true, blockedReason: true, checkLinks: true, agentBotId: true, coordinatorBotId: true, position: true },
  });
}

/**
 * REVIEW-transition guard (TASK-465). REVIEW and NEEDS_USER mean a bot's work
 * waits on someone, so entering either with no assigned bot is logically
 * invalid: nobody would act on the answer.
 *
 * Given the current stored status/bot and the incoming PATCH fields, returns
 * true when the PATCH would move the task INTO one of them
 * with no effective assigned bot — where the effective bot is the incoming
 * `agentBotId` (if present in the body) ?? the bot already on the task. Only
 * those two are gated; FAILED and every other transition pass regardless.
 */
export function reviewTransitionMissingBot(
  current: { status: string; agentBotId: string | null },
  incoming: { status?: unknown; agentBotId?: unknown },
): boolean {
  if ((incoming.status !== "REVIEW" && incoming.status !== "NEEDS_USER") || incoming.status === current.status) return false;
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

export async function projectExists(projectId: string): Promise<boolean> {
  return (await prisma.agentProject.count({ where: { id: projectId } })) > 0;
}

/** Max position within a project (append target for a new task). */
export async function getMaxTaskPosition(projectId: string): Promise<number> {
  const maxPos = await prisma.agentTask.aggregate({
    where: { projectId },
    _max: { position: true },
  });
  return maxPos._max.position ?? -1;
}
