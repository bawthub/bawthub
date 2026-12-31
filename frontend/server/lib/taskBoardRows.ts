/**
 * TASK-4359: the cards GET /api/tasks/board lays out.
 *
 * Nearly every card is finished and only adds to a lane's counts, yet decoding
 * and sorting them all held up the whole web server on each bot read. Those
 * cards come back folded: one row per group the board's rules can't tell
 * apart, with `count` saying how many cards it stands for.
 *
 * The lane, search and filter rules stay in lib/taskBoard. The search here is
 * only a first cut that drops cards those rules would drop too.
 */

import { Prisma } from "@prisma/client";
import { isClosedStatus, laneUpdatedWindow, queryTerms, updatedWindow, type BoardScope } from "@/lib/taskBoard";
import { ALL_TASK_ROWS } from "@/lib/taskRowFilters";
import { parseLabelQuery } from "@/lib/taskLabels";
import { TASK_STATUSES } from "@/lib/taskStatuses";
import type { BoardRowsScope, BoardSourceTask } from "./taskBoardView";
import { STATUS_SINCE } from "./taskGridRows";

const CLOSED_STATUSES = TASK_STATUSES.filter(isClosedStatus);

type BoardSqlRow = Omit<BoardSourceTask, "project" | "count"> & {
  count: number;
  projectId: string | null;
  projectName: string | null;
};

/**
 * What a card is grouped by: its own id, or for a finished card the reply
 * can't list, everything the board's rules could still tell it apart by.
 */
function groupKey(scope: BoardScope, nowMs: number, rows: BoardRowsScope | "finished"): Prisma.Sql {
  // The search reads each card's own title.
  if (queryTerms(scope.query).length > 0) return Prisma.sql`c."id"`;
  // Every lane but Done goes by the general window.
  const cutoffs = [laneUpdatedWindow("", scope.updated), laneUpdatedWindow("done", scope.updated)]
    .flatMap((window) => updatedWindow(window).ms ?? [])
    .map((ms) => new Date(nowMs - ms).toISOString());
  const closed = Prisma.sql`c."status" = ANY(${CLOSED_STATUSES}::text[])`;
  // rows=active only counts finished cards; the others list those inside a window.
  const folded = rows === "active" ? closed
    : cutoffs.length === 0 ? Prisma.sql`FALSE`
      : Prisma.sql`${closed} AND GREATEST(c."updatedAt", c."statusSince") < LEAST(${Prisma.join(cutoffs.map((at) => Prisma.sql`${at}::timestamp`))})`;
  const { project, bot, priority } = scope.filters;
  const parts = [
    Prisma.sql`c."status"`,
    Prisma.sql`c."archivedAt" IS NOT NULL`,
    ...(project !== ALL_TASK_ROWS.project ? [Prisma.sql`c."projectId"`] : []),
    ...(bot !== ALL_TASK_ROWS.bot ? [Prisma.sql`c."agentBotId"`] : []),
    ...(priority !== ALL_TASK_ROWS.priority ? [Prisma.sql`c."priority"`] : []),
    // Which side of each cutoff it is on, by both clocks a lane may use.
    ...cutoffs.flatMap((at) => [
      Prisma.sql`c."updatedAt" >= ${at}::timestamp`,
      Prisma.sql`COALESCE(c."statusSince", c."updatedAt") >= ${at}::timestamp`,
    ]),
  ];
  return Prisma.sql`CASE WHEN ${folded} THEN jsonb_build_array(${Prisma.join(parts)})::text ELSE c."id" END`;
}

/**
 * Plain ASCII terms only: the database may not lower-case other letters as
 * JavaScript does. Labels are cut whole here, so the finished cards that are
 * folded together all have them.
 */
function mayMatch({ query, filters }: BoardScope): Prisma.Sql {
  const labels = [...parseLabelQuery(query).labels, ...(filters.label ? [filters.label] : [])];
  const terms = queryTerms(query).filter((term) => /^[\x20-\x7e]+$/.test(term));
  return terms.reduce((sql, term) => Prisma.sql`${sql}
      AND strpos(lower(concat_ws(E'\\n', t."shortId", t."title", p."name", t."agentBotId", array_to_string(t."labels", E'\\n'))), ${term}) > 0`,
  labels.length > 0 ? Prisma.sql` AND t."labels" @> ${labels}::text[]` : Prisma.empty);
}

/** The cards for a board reply built with the same scope, clock and rows; most recently updated first. */
export async function readBoardRows(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  scope: BoardScope,
  nowMs: number,
  rows: BoardRowsScope | "finished",
): Promise<BoardSourceTask[]> {
  const found = await db.$queryRaw<BoardSqlRow[]>`
    WITH c AS (
      SELECT t."id", t."shortId", t."title", t."status"::text AS "status", t."priority"::text AS "priority",
        t."agentBotId", t."focusRank", t."focusedAt", t."archivedAt", t."updatedAt", t."blockedReason", t."labels",
        t."waitingOn"::text AS "waitingOn", t."waitingReason", t."waitingSince",
        t."coordinatorBotId", t."projectId", p."name" AS "projectName", ${STATUS_SINCE} AS "statusSince"
      FROM "AgentTask" t
      LEFT JOIN "AgentProject" p ON p."id" = t."projectId"
      WHERE t."status" <> 'DELETED'${mayMatch(scope)}
    ), keyed AS (
      SELECT c.*, ${groupKey(scope, nowMs, rows)} AS "key" FROM c
    ), folded AS (
      SELECT DISTINCT ON ("key") *, (count(*) OVER (PARTITION BY "key"))::int AS "count"
      FROM keyed
      ORDER BY "key", "updatedAt" DESC
    )
    SELECT "id", "shortId", "title", "status", "priority", "agentBotId", "focusRank", "focusedAt", "archivedAt",
      "updatedAt", "blockedReason", "labels", "waitingOn", "waitingReason", "waitingSince", "statusSince",
      "coordinatorBotId", "projectId", "projectName", "count"
    FROM folded
    ORDER BY "updatedAt" DESC`;
  return found.map(({ projectId, projectName, ...task }) => ({
    ...task,
    project: projectId !== null && projectName !== null ? { id: projectId, name: projectName } : null,
  }));
}
