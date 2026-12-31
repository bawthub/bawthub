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
  /** "Where to look" links; only a NEEDS_USER card shows them, so [] elsewhere. */
  checkLinks: Prisma.JsonValue;
  labels: string[];
  modelId: string | null;
  planned: boolean;
  projectId: string | null;
  agentBotId: string | null;
  coordinatorBotId: string | null;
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

/**
 * When task `t` entered its status: its last transition, unless that doesn't
 * lead to the current status (old audit data, or a task created directly in it).
 */
export const STATUS_SINCE = Prisma.sql`
      (SELECT CASE WHEN a."meta"->>'to' = t."status"::text THEN a."createdAt" END
        FROM "AgentActivity" a
        WHERE a."taskId" = t."id" AND a."type" = 'task.status_changed'
        ORDER BY a."createdAt" DESC, a."id" DESC LIMIT 1)`;

const excerpt = (column: Prisma.Sql) => Prisma.sql`
  CASE WHEN length(${column}) > ${GRID_TEXT_EXCERPT_CHARS}::int
    THEN rtrim(left(${column}, ${GRID_TEXT_EXCERPT_CHARS}::int), E' \\t\\r\\n') || '…'
    ELSE ${column} END`;

type GridReadOptions = { ids?: readonly string[]; includeDeleted?: boolean };

/** How the read writes the two things a row and its JSON differ in: timestamps and the project. */
interface GridForm { time: (column: Prisma.Sql) => Prisma.Sql; project: Prisma.Sql }

/** For gridRowOf. */
const AS_ROWS: GridForm = {
  time: (column) => column,
  project: Prisma.sql`p."name" AS "projectName", p."color" AS "projectColor", p."icon" AS "projectIcon",
      p."agentBotId" AS "projectBotId", p."createdAt" AS "projectCreatedAt", p."updatedAt" AS "projectUpdatedAt"`,
};

/** A stored timestamp (UTC, no zone) as JavaScript writes a Date in JSON. */
const isoOf = (column: Prisma.Sql) => Prisma.sql`to_char(${column}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** GridTaskRow's own shape, ready for row_to_json. */
const AS_JSON: GridForm = {
  time: isoOf,
  project: Prisma.sql`CASE WHEN p."id" IS NOT NULL THEN json_build_object(
        'id', p."id", 'name', p."name", 'color', p."color", 'icon', p."icon", 'agentBotId', p."agentBotId",
        'createdAt', ${isoOf(Prisma.sql`p."createdAt"`)}, 'updatedAt', ${isoOf(Prisma.sql`p."updatedAt"`)}) END AS "project"`,
};

const gridSelect = ({ time, project }: GridForm, { ids, includeDeleted = false }: GridReadOptions) => Prisma.sql`
    SELECT t."id", t."shortId", t."title", t."outcome",
      ${excerpt(Prisma.sql`t."description"`)} AS "description",
      ${excerpt(Prisma.sql`t."response"`)} AS "response",
      t."status"::text AS "status", t."priority"::text AS "priority",
      t."blockedReason", t."waitingOn"::text AS "waitingOn", t."waitingReason", ${time(Prisma.sql`t."waitingSince"`)} AS "waitingSince",
      CASE WHEN t."status" = 'NEEDS_USER' THEN t."checkLinks" ELSE '[]'::jsonb END AS "checkLinks",
      t."labels", t."modelId", t."planned", t."projectId", t."agentBotId", t."coordinatorBotId", ${time(Prisma.sql`t."createdAt"`)} AS "createdAt", ${time(Prisma.sql`t."updatedAt"`)} AS "updatedAt",
      t."position", t."focusRank", ${time(Prisma.sql`t."focusedAt"`)} AS "focusedAt", ${time(Prisma.sql`t."archivedAt"`)} AS "archivedAt",
      ${time(STATUS_SINCE)} AS "statusSince",
      (SELECT count(*)::int FROM "AgentStep" s WHERE s."taskId" = t."id") AS "stepsTotal",
      (SELECT count(*)::int FROM "AgentStep" s WHERE s."taskId" = t."id" AND s."status" = 'COMPLETED') AS "stepsDone",
      ARRAY(SELECT d."A" FROM "_TaskDependencies" d WHERE d."B" = t."id" ORDER BY d."A") AS "dependsOnIds",
      (SELECT count(*)::int FROM "_TaskDependencies" d WHERE d."A" = t."id") AS "dependedOnByCount",
      (SELECT count(*)::int FROM "AgentActivity" a WHERE a."taskId" = t."id") AS "activitiesCount",
      (SELECT count(*)::int FROM "Upload" u WHERE u."taskId" = t."id") AS "uploadsCount",
      COALESCE(cardinality(t."imageUrls"), 0) AS "imageCount",
      ${project}
    FROM "AgentTask" t
    LEFT JOIN "AgentProject" p ON p."id" = t."projectId"
    WHERE ${includeDeleted ? Prisma.sql`TRUE` : Prisma.sql`t."status" <> 'DELETED'`}
      AND ${ids ? Prisma.sql`t."id" = ANY(${[...ids]}::text[])` : Prisma.sql`TRUE`}
    ORDER BY t."updatedAt" DESC`;

/**
 * Grid rows, most recently updated first: every task, or only `ids`. Deleted
 * tasks are left out unless asked for, so an id with no row is a deleted task.
 */
export async function readGridRows(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  options: GridReadOptions = {},
): Promise<GridTaskRow[]> {
  const rows = await db.$queryRaw<GridSqlRow[]>(gridSelect(AS_ROWS, options));
  return rows.map(gridRowOf);
}

/**
 * TASK-4362: every task's grid row, as the JSON text of the array readGridRows
 * gives. The database writes it, so thousands of rows pass through this
 * process as one string: building them here held up everything else it serves.
 */
export async function readGridJson(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  options: Pick<GridReadOptions, "includeDeleted"> = {},
): Promise<{ tasks: string; total: number }> {
  const [read] = await db.$queryRaw<{ tasks: string; total: number }[]>`
    SELECT count(*)::int AS "total", COALESCE(json_agg(row_to_json(g)), '[]')::text AS "tasks"
    FROM (${gridSelect(AS_JSON, options)}) g`;
  return read;
}
