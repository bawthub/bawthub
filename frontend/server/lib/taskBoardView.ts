/**
 * GET /api/tasks/board (TASK-1460): the task board as data, for bots. The
 * lanes, their order, which tasks sit in each and which the time filter
 * leaves out all come from lib/taskBoard, the rules the board page draws
 * with, so the same filters give the same board. This file only reads the
 * query string and shapes the reply: compact rows, no descriptions.
 *
 * It is the board with every column shown. Hiding columns is a per-browser
 * preference (useBoardColumns) the server never sees, so a column the page
 * hides by default (the status view's Cancelled) is in the reply.
 *
 * TASK-1555: `rows=active` keeps every lane and its counts but sends cards
 * only for the active lanes (open columns, not drawers): a bot asking
 * "what's going on" doesn't pay for the backlog, Done and Archived cards.
 */

import { archiveAllTargets, boardLayout, boardScopeOf, isClosedLane, updatedWindow, type BoardRow, type BoardScope, type LaneSlice, type UpdatedWindow } from "@/lib/taskBoard";
import type { TaskPriority, TaskStatus } from "@/lib/taskStatuses";
import { statusSinceOf } from "./taskGridRows";

/** The task fields the board reads, as listGridTasks returns them. */
export interface BoardSourceTask {
  id: string;
  shortId: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  agentBotId: string | null;
  focusRank: number | null;
  focusedAt: Date | null;
  archivedAt: Date | null;
  updatedAt: Date;
  blockedReason: string | null;
  waitingOn: string | null;
  waitingReason: string | null;
  waitingSince: Date | null;
  activities?: readonly { createdAt: Date | string; meta: unknown }[];
  project: { id: string; name: string } | null;
}

/** One task on the board, as the endpoint returns it. */
export interface BoardTaskRow {
  /** TASK-2700: the cuid, so a turn attributed by id still finds its card. */
  id: string;
  shortId: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  agentBotId: string | null;
  focusRank: number | null;
  archivedAt: string | null;
  updatedAt: string;
  blockedReason: string | null;
  /** TASK-2115: present only on WAITING rows. */
  waitingOn?: string | null;
  waitingReason?: string | null;
  waitingSince?: string | null;
}

/** One lane: a column, or a drawer shown inside the column `in` names. */
export interface BoardLaneView {
  id: string;
  label: string;
  /** Set on a drawer: the column it sits in. */
  in?: string;
  /** The Updated time filter applies to this lane. */
  windowed: boolean;
  /** Tasks the board shows in the lane. */
  shown: number;
  /** Tasks the time filter leaves out (the board's "older" footer). */
  older: number;
  /** An open column, not a drawer: the lanes `rows=active` sends cards for. */
  active: boolean;
  /** The shown tasks, in board order; the first `limit` when one is set. */
  rows: BoardTaskRow[];
  /** Set when `rows=active` left this inactive lane's cards out; its counts are whole. */
  rowsOmitted?: true;
}

/** Which lanes carry cards: every lane, or only the active ones. */
export type BoardRowsScope = "all" | "active";
const BOARD_ROWS_SCOPES: readonly BoardRowsScope[] = ["all", "active"];

export interface TaskBoardReply {
  view: BoardScope["view"];
  lane?: string;
  /** The general time window, which kanban Done overrides to 24h when not supplied. */
  updated: UpdatedWindow;
  q: string;
  filters: BoardScope["filters"];
  /** The rows scope applied: echoed so a caller can tell this build honours it. */
  rows: BoardRowsScope;
  /** When the board was laid out: the time filter's reference point. */
  now: string;
  lanes: BoardLaneView[];
}

type SourceRow = BoardRow & { source: BoardSourceTask };

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function sourceRow(t: BoardSourceTask): SourceRow {
  return {
    id: t.id,
    shortId: t.shortId,
    title: t.title,
    status: t.status,
    priority: t.priority,
    agentBotId: t.agentBotId,
    project: t.project,
    focusRank: t.focusRank,
    focusedAt: iso(t.focusedAt),
    archivedAt: iso(t.archivedAt),
    updatedAt: t.updatedAt.toISOString(),
    statusSince: statusSinceOf(t),
    // TASK-2115: the "Waiting on" filter reads it.
    waitingOn: t.waitingOn,
    source: t,
  };
}

/**
 * TASK-1679: the ids "Archive all" archives for `scope`, by the same rule
 * the board page counts its confirm with (lib/taskBoard archiveAllTargets):
 * the Done lane under the board's search and filters, any age.
 */
export function archiveAllIds(tasks: readonly BoardSourceTask[], scope: BoardScope): string[] {
  return archiveAllTargets(tasks.map(sourceRow), scope).map((r) => r.id);
}

function laneView(
  slice: LaneSlice<SourceRow>,
  limit: number | null,
  rowsScope: BoardRowsScope,
  inColumn?: string,
): BoardLaneView {
  const active = inColumn === undefined && !isClosedLane(slice.lane);
  const omitted = rowsScope === "active" && !active;
  const shown = omitted ? [] : limit === null ? slice.items : slice.items.slice(0, limit);
  return {
    id: slice.lane.id,
    label: slice.lane.label,
    ...(inColumn !== undefined && { in: inColumn }),
    windowed: slice.lane.windowed === true,
    shown: slice.items.length,
    older: slice.older,
    active,
    ...(omitted && { rowsOmitted: true as const }),
    rows: shown.map(({ source: t }) => ({
      id: t.id,
      shortId: t.shortId,
      title: t.title,
      status: t.status,
      priority: t.priority,
      agentBotId: t.agentBotId,
      focusRank: t.focusRank,
      archivedAt: iso(t.archivedAt),
      updatedAt: t.updatedAt.toISOString(),
      blockedReason: t.blockedReason,
      ...(t.status === "WAITING" && {
        waitingOn: t.waitingOn, waitingReason: t.waitingReason, waitingSince: iso(t.waitingSince),
      }),
    })),
  };
}

/**
 * The board for `scope` at `nowMs`, laid out as the page lays it out with no
 * columns hidden: each rendered column, followed by the drawers it shows.
 * `limit` caps each lane's rows and `rowsScope` picks the lanes that carry
 * any; every lane's counts stay whole.
 */
export function buildBoardView(
  tasks: readonly BoardSourceTask[],
  scope: BoardScope,
  nowMs: number,
  limit: number | null = null,
  rowsScope: BoardRowsScope = "all",
): TaskBoardReply {
  const rows = tasks.map(sourceRow);
  const { columns } = boardLayout(rows, scope, nowMs);
  return {
    view: scope.view,
    ...(scope.lane && { lane: scope.lane }),
    updated: updatedWindow(scope.updated).id,
    q: scope.query,
    filters: scope.filters,
    rows: rowsScope,
    now: new Date(nowMs).toISOString(),
    lanes: columns.flatMap((c) => [
      laneView(c, limit, rowsScope),
      ...c.drawers.map((d) => laneView(d, limit, rowsScope, c.lane.id)),
    ]),
  };
}

/**
 * The board scope (the board page's URL params: view, updated, q, project,
 * bot, priority), the per-lane row limit and the rows scope from a query
 * string. A limit that is not a positive safe integer is an error; none means
 * every row. `rows` is "all" (the default) or "active"; anything else is an
 * error, never a silent full board.
 */
export function boardQueryOf(
  get: (key: string) => string | undefined,
): { scope: BoardScope; limit: number | null; rows: BoardRowsScope } | { error: string } {
  const rawRows = get("rows");
  // An empty `rows=` is a value, not an absent param: it gets the error too.
  const rows = rawRows === undefined ? "all" : BOARD_ROWS_SCOPES.find((r) => r === rawRows);
  if (rows === undefined) return { error: `rows must be one of: ${BOARD_ROWS_SCOPES.join(", ")}` };
  const raw = get("limit");
  if (raw === undefined || raw === "") return { scope: boardScopeOf(get), limit: null, rows };
  const limit = /^[1-9]\d*$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(limit)) return { error: "limit must be a positive integer" };
  return { scope: boardScopeOf(get), limit, rows };
}
