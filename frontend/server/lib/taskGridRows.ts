/**
 * TASK-1346, TASK-3987: the lean task row behind All Tasks, the Board and Projects.
 *
 * They load every task, so each row carries only what they show: scalars,
 * counts, a slim project, and short excerpts of the long text fields. The full
 * description/response live in the task popup (its own fetch); All Tasks
 * search reaches them through GET /api/tasks/grid/search.
 *
 * One SQL statement cuts the text and counts in the database, so a board load
 * never moves the full text through this process, which also relays chat. The
 * same read by id gives task_changed the rows a write changed.
 */

import { Prisma } from "@prisma/client";
import type { TaskPriority, TaskStatus, TaskWaitingOn } from "@/lib/taskStatuses";

/** Characters of description/response a grid row keeps. */
export const GRID_TEXT_EXCERPT_CHARS = 160;

/** The scalar columns as selected; the project columns are folded by gridRowOf. */
interface GridSqlRow {
  id: string;
  shortId: string;
  title: string;
  outcome: string | null;
  description: string | null;
  response: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  blockedReason: string | null;
  waitingOn: TaskWaitingOn | null;
  waitingReason: string | null;
  waitingSince: Date | null;
  /** "Where to look" links; only a REVIEW card shows them, so [] elsewhere. */
  checkLinks: Prisma.JsonValue;
  modelId: string | null;
  planned: boolean;
  projectId: string | null;
  agentBotId: string | null;
  createdAt: Date;
  updatedAt: Date;
  position: number;
  focusRank: number | null;
  focusedAt: Date | null;
  archivedAt: Date | null;
  /** When it entered its current status; null when the audit history doesn't say. */
  statusSince: Date | null;
  stepsTotal: number;
  stepsDone: number;
  dependsOnIds: string[];
  dependedOnByCount: number;
  activitiesCount: number;
  uploadsCount: number;
  imageCount: number;
  projectName: string | null;
  projectColor: string | null;
  projectIcon: string | null;
  projectBotId: string | null;
  projectCreatedAt: Date | null;
  projectUpdatedAt: Date | null;
}

type ProjectColumn = "projectName" | "projectColor" | "projectIcon" | "projectBotId" | "projectCreatedAt" | "projectUpdatedAt";

export type GridTaskRow = Omit<GridSqlRow, ProjectColumn> & {
  project: {
    id: string; name: string; color: string | null; icon: string | null;
    agentBotId: string | null; createdAt: Date; updatedAt: Date;
  } | null;
};

export function gridRowOf(row: GridSqlRow): GridTaskRow {
  const { projectName, projectColor, projectIcon, projectBotId, projectCreatedAt, projectUpdatedAt, ...task } = row;
  return {
    ...task,
    project: task.projectId !== null && projectName !== null && projectCreatedAt && projectUpdatedAt ? {
      id: task.projectId, name: projectName, color: projectColor, icon: projectIcon,
      agentBotId: projectBotId, createdAt: projectCreatedAt, updatedAt: projectUpdatedAt,
    } : null,
  };
}

const excerpt = (column: Prisma.Sql) => Prisma.sql`
  CASE WHEN length(${column}) > ${GRID_TEXT_EXCERPT_CHARS}::int
    THEN rtrim(left(${column}, ${GRID_TEXT_EXCERPT_CHARS}::int), E' \\t\\r\\n') || '…'
    ELSE ${column} END`;

/**
 * Grid rows, most recently updated first: every task, or only `ids`. Deleted
 * tasks are left out unless asked for, so an id with no row is a deleted task.
 */
export async function readGridRows(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  { ids, includeDeleted = false }: { ids?: readonly string[]; includeDeleted?: boolean } = {},
): Promise<GridTaskRow[]> {
  const rows = await db.$queryRaw<GridSqlRow[]>`
    SELECT t."id", t."shortId", t."title", t."outcome",
      ${excerpt(Prisma.sql`t."description"`)} AS "description",
      ${excerpt(Prisma.sql`t."response"`)} AS "response",
      t."status"::text AS "status", t."priority"::text AS "priority",
      t."blockedReason", t."waitingOn"::text AS "waitingOn", t."waitingReason", t."waitingSince",
      CASE WHEN t."status" = 'REVIEW' THEN t."checkLinks" ELSE '[]'::jsonb END AS "checkLinks",
      t."modelId", t."planned", t."projectId", t."agentBotId", t."createdAt", t."updatedAt",
      t."position", t."focusRank", t."focusedAt", t."archivedAt",
      -- The last transition, unless it doesn't lead to the current status
      -- (old audit data, or a task created directly in it).
      (SELECT CASE WHEN a."meta"->>'to' = t."status"::text THEN a."createdAt" END
        FROM "AgentActivity" a
        WHERE a."taskId" = t."id" AND a."type" = 'task.status_changed'
        ORDER BY a."createdAt" DESC, a."id" DESC LIMIT 1) AS "statusSince",
      (SELECT count(*)::int FROM "AgentStep" s WHERE s."taskId" = t."id") AS "stepsTotal",
      (SELECT count(*)::int FROM "AgentStep" s WHERE s."taskId" = t."id" AND s."status" = 'COMPLETED') AS "stepsDone",
      ARRAY(SELECT d."A" FROM "_TaskDependencies" d WHERE d."B" = t."id" ORDER BY d."A") AS "dependsOnIds",
      (SELECT count(*)::int FROM "_TaskDependencies" d WHERE d."A" = t."id") AS "dependedOnByCount",
      (SELECT count(*)::int FROM "AgentActivity" a WHERE a."taskId" = t."id") AS "activitiesCount",
      (SELECT count(*)::int FROM "Upload" u WHERE u."taskId" = t."id") AS "uploadsCount",
      COALESCE(cardinality(t."imageUrls"), 0) AS "imageCount",
      p."name" AS "projectName", p."color" AS "projectColor", p."icon" AS "projectIcon",
      p."agentBotId" AS "projectBotId", p."createdAt" AS "projectCreatedAt", p."updatedAt" AS "projectUpdatedAt"
    FROM "AgentTask" t
    LEFT JOIN "AgentProject" p ON p."id" = t."projectId"
    WHERE ${includeDeleted ? Prisma.sql`TRUE` : Prisma.sql`t."status" <> 'DELETED'`}
      AND ${ids ? Prisma.sql`t."id" = ANY(${[...ids]}::text[])` : Prisma.sql`TRUE`}
    ORDER BY t."updatedAt" DESC`;
  return rows.map(gridRowOf);
}
