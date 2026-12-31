// The task board's lane rules (TASK-1460): the two board views, which lanes
// show, which tasks land in each and in what order, and the Updated time
// filter. Shared by the board page (app/(app)/(dashboard)/tasks/board) and
// GET /api/tasks/board (server/routes/tasks.ts), so a bot reading the board
// sees the lanes the page draws. Pure: no React and no look (each lane's icon
// and color are the UI's, from STATUS_META by the lane's drop status).
//
// A lane is a set of statuses, optionally narrowed by focus and by archive
// (TASK-1380), plus the status a dropped card takes. The kanban view groups
// the workflow into Needs you / Review / Doing / Waiting / To do / Done, with the
// unfocused not-started work in a Backlog drawer under To do and the archived
// finished work in an Archived drawer under Done; the status view is one lane
// per status.

import { ARCHIVABLE_STATUSES, isArchived } from "./taskArchive";
import { hasLabel, normalizeLabel, parseLabelQuery } from "./taskLabels";
import { ALL_TASK_ROWS, matchesTaskRowFilters, type TaskRowFilters } from "./taskRowFilters";
import { priorityOrder, TASK_STATUS_INFO, type TaskPriority, type TaskStatus } from "./taskStatuses";

/** The row fields the lane rules read. The page's grid rows and the endpoint's rows both have them. */
export interface BoardRow {
  id: string;
  shortId: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  agentBotId?: string | null;
  project?: { id: string; name: string } | null;
  focusRank?: number | null;
  focusedAt?: string | null;
  archivedAt?: string | null;
  /** ISO timestamp. */
  updatedAt: string;
  /** TASK-2115: set while WAITING. */
  waitingOn?: string | null;
  labels?: readonly string[];
  /** Latest transition into this status, not the most recent card edit. */
  statusSince?: string | null;
  /** TASK-4359: how many cards this row stands for, when the server folded finished ones into it. */
  count?: number;
}

/** How many cards the rows stand for. */
export function cardCount(rows: readonly Pick<BoardRow, "count">[]): number {
  return rows.reduce((total, row) => total + (row.count ?? 1), 0);
}

export type BoardView = "kanban" | "status";
export const BOARD_VIEWS: readonly BoardView[] = ["kanban", "status"];
export const DEFAULT_BOARD_VIEW: BoardView = "kanban";

export interface BoardLane {
  /** Stable id: "todo" / "doing" / ... in the kanban view, the status in the status view. */
  id: string;
  label: string;
  /** Tasks in any of these statuses sit in this lane. */
  statuses: readonly TaskStatus[];
  /** The status a card dropped here from another lane takes (and whose look the lane wears). */
  drop: TaskStatus;
  /** Shown only while it holds a (matching) task. */
  whenNotEmpty?: boolean;
  /**
   * Narrows the lane by focus: "focused" holds only focused tasks, in focus
   * order, and a drop focuses; "unfocused" holds only unfocused ones, and a
   * drop unfocuses. Absent: focus does not decide the lane.
   */
  focus?: "focused" | "unfocused";
  /**
   * Narrows the lane by archive: false holds only unarchived tasks (Done),
   * true only archived ones (the Archived drawer). A drop sets it, and each
   * card's button flips it. Absent: archive does not decide the lane.
   */
  archived?: boolean;
  /** Focused tasks first, in focus order, then the rest (Doing). */
  focusFirst?: boolean;
  /** The board's Updated time filter applies to this lane. */
  windowed?: boolean;
}

type LaneOptions = Pick<BoardLane, "whenNotEmpty" | "focus" | "archived" | "focusFirst" | "windowed">;

function lane(id: string, label: string, statuses: readonly TaskStatus[], drop: TaskStatus, options: LaneOptions = {}): BoardLane {
  return { id, label, statuses, drop, ...options };
}

/** Not started: To do when focused, the Backlog drawer when not. */
const NOT_STARTED: readonly TaskStatus[] = ["QUEUED", "PLANNING", "REFINED"];

/** Done and the Archived drawer: finished work, less CANCELLED (see KANBAN_LANES). */
export const KANBAN_DONE_STATUSES: readonly TaskStatus[] = ARCHIVABLE_STATUSES.filter((s) => s !== "CANCELLED");

/**
 * Kanban reads Needs you (the one lane waiting on the operator), Review
 * (finished work its coordinator checks), Doing, Waiting, then To do and Done
 * (TASK-2718, TASK-4685). Doing contains only In Progress; blocked and bug
 * reports have an exception lane. Focus and archive semantics are unchanged.
 * Open columns never age out.
 */
export const KANBAN_LANES: readonly BoardLane[] = [
  lane("needs-you", "Needs you", ["NEEDS_USER"], "NEEDS_USER"),
  lane("review", "Review", ["REVIEW"], "REVIEW"),
  lane("doing", "Doing", ["IN_PROGRESS"], "IN_PROGRESS", { focusFirst: true }),
  lane("waiting", "Waiting", ["WAITING"], "WAITING"),
  lane("blocked", "Blocked & bugs", ["BLOCKED", "BUG"], "BLOCKED", { whenNotEmpty: true }),
  lane("todo", "To do", NOT_STARTED, "QUEUED", { focus: "focused" }),
  lane("done", "Done", KANBAN_DONE_STATUSES, "COMPLETED", { archived: false, windowed: true }),
];

/**
 * Unfocused not-started work, in a drawer under To do. Windowed (TASK-1413):
 * the backlog follows the time filter, its older tasks counted in the drawer.
 */
export const BACKLOG_LANE: BoardLane = lane("backlog", "Backlog", NOT_STARTED, "QUEUED", { focus: "unfocused", windowed: true });

/**
 * Archived finished work, in a drawer under Done: a peek to unarchive from,
 * shown only while it holds a task. It follows the general time window,
 * not Done's shorter default.
 */
export const ARCHIVED_LANE: BoardLane = lane("archived", "Archived", KANBAN_DONE_STATUSES, "COMPLETED", {
  archived: true, windowed: true, whenNotEmpty: true,
});

/** The workflow statuses, left to right. */
const STATUS_FLOW: readonly TaskStatus[] = ["QUEUED", "PLANNING", "REFINED", "IN_PROGRESS", "REVIEW", "NEEDS_USER", "COMPLETED"];
/** Exception lanes: shown only while they hold a (matching) task. */
const STATUS_EXCEPTIONS: readonly TaskStatus[] = ["BUG", "FAILED"];

/**
 * One lane per status: Blocked first (only while it holds a task, like the
 * exception lanes), the workflow, the exception lanes, then Cancelled. Every
 * lane is windowed.
 */
export const STATUS_LANES: readonly BoardLane[] = [
  lane("BLOCKED", "Blocked", ["BLOCKED"], "BLOCKED", { whenNotEmpty: true, windowed: true }),
  ...STATUS_FLOW.flatMap((s) => [
    lane(s, TASK_STATUS_INFO[s].label, [s], s, { windowed: true }),
    // TASK-2115: WAITING follows In Progress, shown only while it holds a task.
    ...(s === "IN_PROGRESS" ? [lane("WAITING", TASK_STATUS_INFO.WAITING.label, ["WAITING"], "WAITING", { whenNotEmpty: true, windowed: true })] : []),
  ]),
  ...STATUS_EXCEPTIONS.map((s) => lane(s, TASK_STATUS_INFO[s].label, [s], s, { whenNotEmpty: true, windowed: true })),
  lane("CANCELLED", TASK_STATUS_INFO.CANCELLED.label, ["CANCELLED"], "CANCELLED", { windowed: true }),
];

/** The columns, per view. */
export const BOARD_LANES: Record<BoardView, readonly BoardLane[]> = {
  kanban: KANBAN_LANES,
  status: STATUS_LANES,
};

export interface BoardDrawerSpec {
  lane: BoardLane;
  /** The column it sits in. */
  in: string;
}

/** Lanes rendered as drawers inside other lanes' columns, per view. */
export const BOARD_DRAWERS: Record<BoardView, readonly BoardDrawerSpec[]> = {
  kanban: [
    { lane: BACKLOG_LANE, in: "todo" },
    { lane: ARCHIVED_LANE, in: "done" },
  ],
  status: [],
};

/** Every lane a task can sit in for a view: the columns, then the drawers. */
export function boardLanes(view: BoardView): readonly BoardLane[] {
  return [...BOARD_LANES[view], ...BOARD_DRAWERS[view].map((d) => d.lane)];
}

type LaneState = Pick<BoardRow, "status" | "focusRank" | "archivedAt">;

export function isFocused(task: Pick<BoardRow, "focusRank">): boolean {
  return task.focusRank != null;
}

/** The lane a task sits in (every board task has exactly one per view's boardLanes). */
export function laneOf(lanes: readonly BoardLane[], task: LaneState): BoardLane | undefined {
  return lanes.find((l) => l.statuses.includes(task.status)
    && (l.focus === undefined || (l.focus === "focused") === isFocused(task))
    && (l.archived === undefined || l.archived === isArchived(task)));
}

/** Focus order: rank, then time focused, then id (the server's tie-break). */
function compareFocus(a: BoardRow, b: BoardRow): number {
  return (a.focusRank ?? Infinity) - (b.focusRank ?? Infinity)
    || (Date.parse(a.focusedAt ?? "") || 0) - (Date.parse(b.focusedAt ?? "") || 0)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Ids of every focused task, first to last: the global order a placement applies to. */
export function focusOrder(rows: readonly BoardRow[]): string[] {
  return rows.filter(isFocused).sort(compareFocus).map((t) => t.id);
}

export type BoardGroups<T extends BoardRow = BoardRow> = Map<string, T[]>;

/**
 * Lower-cased search terms: words split on whitespace, with a "quoted phrase"
 * kept as one term. `label:` terms are not text (parseLabelQuery).
 */
export function queryTerms(query: string): string[] {
  const terms: string[] = [];
  for (const m of parseLabelQuery(query).text.toLowerCase().matchAll(/"([^"]*)"|(\S+)/g)) {
    const term = (m[1] ?? m[2] ?? "").trim();
    if (term) terms.push(term);
  }
  return terms;
}

/**
 * Case-insensitive match on TASK-ID, title, project name, assigned bot and labels.
 * Every term must appear in at least one of those fields, in any order; a
 * `label:` term names a label the task must have.
 */
export function matchesQuery(task: BoardRow, query: string): boolean {
  if (!parseLabelQuery(query).labels.every((label) => hasLabel(task, label))) return false;
  const terms = queryTerms(query);
  if (!terms.length) return true;
  const fields = [task.shortId, task.title, task.project?.name, task.agentBotId, ...(task.labels ?? [])]
    .filter((f): f is string => !!f).map((f) => f.toLowerCase());
  return terms.every((term) => fields.some((field) => field.includes(term)));
}

function updatedMs(task: BoardRow): number {
  return Date.parse(task.updatedAt) || 0;
}

/** A status in the "closed" group (lib/taskStatuses). */
export function isClosedStatus(status: TaskStatus): boolean {
  return TASK_STATUS_INFO[status]?.group === "closed";
}

/** A lane holding closed statuses: Done, Completed, Failed, Cancelled. */
export function isClosedLane(l: BoardLane): boolean {
  return l.statuses.some(isClosedStatus);
}

const HOUR_MS = 60 * 60 * 1000;

/**
 * The board's time filter: windowed lanes (Done and Backlog in the kanban view, every
 * lane in the status view) show recent tasks. By default Done shows the last
 * 24 hours rather than the lifetime stack.
 */
export const UPDATED_WINDOWS = [
  { id: "1h", label: "Last hour", ms: HOUR_MS },
  { id: "6h", label: "Last 6 hours", ms: 6 * HOUR_MS },
  { id: "24h", label: "Last 24 hours", ms: 24 * HOUR_MS },
  { id: "48h", label: "Last 48 hours", ms: 48 * HOUR_MS },
  { id: "7d", label: "Last 7 days", ms: 7 * 24 * HOUR_MS },
  { id: "30d", label: "Last 30 days", ms: 30 * 24 * HOUR_MS },
  { id: "all", label: "Any time", ms: null },
] as const;
export type UpdatedWindow = (typeof UPDATED_WINDOWS)[number]["id"];
export type BoardUpdatedFilter = UpdatedWindow | "default";
export const DEFAULT_UPDATED_WINDOW: UpdatedWindow = "7d";
const DEFAULT_DONE_WINDOW: UpdatedWindow = "24h";

export function updatedWindow(id: string | null | undefined) {
  return UPDATED_WINDOWS.find((w) => w.id === id) ?? UPDATED_WINDOWS.find((w) => w.id === DEFAULT_UPDATED_WINDOW)!;
}

/** Only kanban Done has a shorter default. An explicit filter overrides it. */
export function laneUpdatedWindow(laneId: string, filter: BoardUpdatedFilter): UpdatedWindow {
  if (filter !== "default") return filter;
  return laneId === "done" ? DEFAULT_DONE_WINDOW : DEFAULT_UPDATED_WINDOW;
}

/** What the board shows: its URL state, less the browser-only column choices. */
export interface BoardScope {
  view: BoardView;
  updated: BoardUpdatedFilter;
  query: string;
  filters: TaskRowFilters;
  /** Temporary deep-link scope; never changes saved hidden columns. */
  lane?: string;
}

/**
 * How many of the board's toolbar filters (project, priority, time window)
 * differ from the product defaults, for the narrow toolbar's count
 * (TASK-1514, TASK-3777). A saved non-default window counts: a short one is the filter
 * most likely to hide tasks. The agent filter is the fleet strip, which shows its
 * own state, so it is not counted here.
 */
export function boardFilterCount({ updated, filters }: Pick<BoardScope, "updated" | "filters">): number {
  return (
    Number(filters.project !== ALL_TASK_ROWS.project) +
    Number(filters.priority !== ALL_TASK_ROWS.priority) +
    Number(!!filters.waiting && filters.waiting !== "all") +
    Number(!!filters.label) +
    Number(updated !== "default")
  );
}

/**
 * The board's scope from its URL params (q, view, updated, project, bot,
 * priority); a missing or unknown value takes its default. The page reads its
 * URL with it and GET /api/tasks/board its query string, so the same link
 * means the same board.
 */
export function boardScopeOf(get: (key: string) => string | null | undefined): BoardScope {
  const rawView = get("view");
  const view = BOARD_VIEWS.find((v) => v === rawView) ?? DEFAULT_BOARD_VIEW;
  const lane = BOARD_LANES[view].find((entry) => entry.id === get("lane"));
  const label = normalizeLabel(get("label") ?? "");
  return {
    view,
    ...(lane && { lane: lane.id }),
    updated: UPDATED_WINDOWS.find((w) => w.id === get("updated"))?.id ?? "default",
    query: get("q") ?? "",
    filters: {
      project: get("project") ?? ALL_TASK_ROWS.project,
      bot: get("bot") ?? ALL_TASK_ROWS.bot,
      priority: get("priority") ?? ALL_TASK_ROWS.priority,
      ...(get("waiting") && get("waiting") !== "all" && { waiting: get("waiting") as string }),
      ...(label && { label }),
    },
  };
}

/**
 * Split a lane's tasks into those updated within `window` of `nowMs` (order
 * kept) and the count of older ones. Done can supply the status-entry clock
 * instead, so editing a completed task doesn't bring it back into the window.
 */
export function splitByUpdated<T extends BoardRow>(
  items: readonly T[],
  nowMs: number,
  window: UpdatedWindow,
  timestamp: (task: T) => number = updatedMs,
): { recent: readonly T[]; older: number } {
  const { ms } = updatedWindow(window);
  if (ms === null) return { recent: items, older: 0 };
  const since = nowMs - ms;
  const recent = items.filter((t) => timestamp(t) >= since);
  return { recent: recent.length === items.length ? items : recent, older: cardCount(items) - cardCount(recent) };
}

/** A lane's cards to show: windowed lanes only those updated within the time filter. */
export function laneItems<T extends BoardRow>(
  l: BoardLane,
  items: readonly T[],
  nowMs: number,
  window: UpdatedWindow,
): { recent: readonly T[]; older: number } {
  if (!l.windowed) return { recent: items, older: 0 };
  return splitByUpdated(items, nowMs, window, l.archived === undefined ? updatedMs : statusSinceMs);
}

function statusSinceMs(task: BoardRow): number {
  return Date.parse(task.statusSince ?? "") || updatedMs(task);
}

function compareUrgency(a: BoardRow, b: BoardRow): number {
  return priorityOrder(a.priority) - priorityOrder(b.priority) || updatedMs(b) - updatedMs(a);
}

/**
 * A focused lane lists the focus order. Doing lists focused work first, in
 * focus order. Other open lanes list the most urgent work first. Closed
 * lanes list the most recently finished first.
 */
function compareTasks(l: BoardLane) {
  if (l.focus === "focused") return compareFocus;
  if (l.focusFirst) {
    return (a: BoardRow, b: BoardRow) =>
      Number(isFocused(b)) - Number(isFocused(a))
      || (isFocused(a) ? compareFocus(a, b) : compareUrgency(a, b));
  }
  if (l.id === "needs-you" || l.id === "review") return (a: BoardRow, b: BoardRow) => statusSinceMs(a) - statusSinceMs(b) || a.id.localeCompare(b.id);
  if (l.archived !== undefined) return (a: BoardRow, b: BoardRow) => statusSinceMs(b) - statusSinceMs(a) || a.id.localeCompare(b.id);
  if (isClosedLane(l)) return (a: BoardRow, b: BoardRow) => updatedMs(b) - updatedMs(a);
  return compareUrgency;
}

/** Group tasks matching the search and filters by lane id, each lane in display order. */
export function groupBoard<T extends BoardRow>(
  rows: readonly T[],
  lanes: readonly BoardLane[],
  query: string,
  filters: TaskRowFilters = ALL_TASK_ROWS,
): BoardGroups<T> {
  const groups: BoardGroups<T> = new Map();
  for (const task of rows) {
    const id = laneOf(lanes, task)?.id;
    if (!id || !matchesQuery(task, query) || !matchesTaskRowFilters(task, filters)) continue;
    const list = groups.get(id);
    if (list) list.push(task);
    else groups.set(id, [task]);
  }
  for (const l of lanes) groups.get(l.id)?.sort(compareTasks(l));
  return groups;
}

/**
 * The lanes to render, in order: every lane the user has not hidden, but a
 * when-not-empty lane only while it holds a (matching) task. If the saved
 * hidden set would leave nothing (canHideLane prevents that, but older saves
 * may predate it), the hidden set is ignored rather than render a blank board.
 */
export function visibleLanes(
  lanes: readonly BoardLane[],
  groups: BoardGroups<BoardRow>,
  hidden: ReadonlySet<string>,
): BoardLane[] {
  const renders = (l: BoardLane) => !l.whenNotEmpty || (groups.get(l.id)?.length ?? 0) > 0;
  const shown = lanes.filter((l) => !hidden.has(l.id) && renders(l));
  return shown.length > 0 ? shown : lanes.filter(renders);
}

/** One lane as the board shows it: its cards (time-filtered) and how many older ones it left out. */
export interface LaneSlice<T extends BoardRow> {
  lane: BoardLane;
  items: readonly T[];
  older: number;
}

/** A column the board renders, with the drawers it shows under its cards. */
export interface ColumnSlice<T extends BoardRow> extends LaneSlice<T> {
  drawers: LaneSlice<T>[];
}

/**
 * The board for `scope` at `nowMs`: the columns it renders, in order, each
 * with its cards and its shown drawers (a when-not-empty drawer only while it
 * has a card in the window). `hidden` is the columns the user turned off (a
 * browser preference; the endpoint has none). `slices` has every lane of the
 * view, rendered or not, by id.
 */
export function boardLayout<T extends BoardRow>(
  rows: readonly T[],
  scope: BoardScope,
  nowMs: number,
  hidden: ReadonlySet<string> = new Set(),
  showAllDone = false,
): { columns: ColumnSlice<T>[]; slices: Map<string, LaneSlice<T>> } {
  const groups = groupBoard(rows, boardLanes(scope.view), scope.query, scope.filters);
  const slices = new Map<string, LaneSlice<T>>();
  for (const l of boardLanes(scope.view)) {
    const window = l.id === "done" && showAllDone ? "all" : laneUpdatedWindow(l.id, scope.updated);
    const { recent, older } = laneItems(l, groups.get(l.id) ?? [], nowMs, window);
    slices.set(l.id, { lane: l, items: recent, older });
  }
  const selected = BOARD_LANES[scope.view].find((lane) => lane.id === scope.lane);
  // A home count link also opens an empty/otherwise hidden lane honestly.
  const shown = selected ? [selected] : visibleLanes(BOARD_LANES[scope.view], groups, hidden);
  const columns = shown.map((l) => ({
    ...slices.get(l.id)!,
    drawers: BOARD_DRAWERS[scope.view]
      .filter((d) => d.in === l.id)
      .map((d) => slices.get(d.lane.id)!)
      .filter((s) => !s.lane.whenNotEmpty || s.items.length > 0),
  }));
  return { columns, slices };
}

/**
 * TASK-1679: the lane "Archive all" clears, if the view has one: the lane
 * holding unarchived finished work (kanban Done). The status view has none.
 */
export function archiveAllLane(view: BoardView): BoardLane | undefined {
  return BOARD_LANES[view].find((l) => l.archived === false);
}

/**
 * TASK-1679: the tasks "Archive all" archives for `scope`: every task the
 * board's search and filters put in the archive-all lane, ignoring the time
 * window, so tasks Done counts as "older" go too. The board page counts its
 * confirm with this and POST /api/tasks/archive-all archives with it, so the
 * confirm's number is the server's set when nothing changed in between.
 */
export function archiveAllTargets<T extends BoardRow>(rows: readonly T[], scope: BoardScope): readonly T[] {
  const lane = archiveAllLane(scope.view);
  if (!lane) return [];
  return groupBoard(rows, boardLanes(scope.view), scope.query, scope.filters).get(lane.id) ?? [];
}
