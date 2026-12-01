/**
 * Task tool results (TASK-1556): tasks_board, tasks_list,
 * tasks_search_semantic, tasks_get and tasks_get_context, parsed into view
 * models plus a one-line header summary each. React-free.
 */

import { asRecord, clip, finishedResult, num, plural, records, str, unwrapToolResult, type Json } from "./parse";

const TASK_ID = /^TASK-\d+$/;

export interface TaskRow {
  shortId: string;
  title: string;
  status?: string;
  priority?: string;
  bot?: string;
  blockedReason?: string;
  waitingOn?: string;
  waitingReason?: string;
  score?: number;
  archived: boolean;
}

export interface BoardLane {
  id: string;
  label: string;
  shown: number;
  older: number;
  rowsOmitted: boolean;
  windowed: boolean;
  active: boolean;
  unrecognized: number;
  rows: TaskRow[];
}

export interface BoardView {
  lanes: BoardLane[];
  query?: string;
  updated?: string;
}

export interface TaskListView {
  tasks: TaskRow[];
  /** Total matching tasks, when the tool reports it. */
  total?: number;
  semantic: boolean;
}

export interface TaskStepRow {
  title: string;
  status?: string;
}

export interface TaskDetail extends TaskRow {
  description?: string;
  response?: string;
  steps: TaskStepRow[];
  checkLinks: number;
}

export interface TaskContextDoc {
  shortId: string;
  title: string;
  status?: string;
  priority?: string;
  bot?: string;
  markdown: string;
}

export function parseTaskRow(value: unknown): TaskRow | null {
  const raw = asRecord(value);
  const shortId = str(raw?.shortId);
  const title = str(raw?.title);
  if (!raw || !shortId || !TASK_ID.test(shortId) || !title) return null;
  return {
    shortId,
    title,
    status: str(raw.status),
    priority: str(raw.priority),
    bot: str(raw.agentBotId),
    blockedReason: str(raw.blockedReason),
    waitingOn: str(raw.waitingOn),
    waitingReason: str(raw.waitingReason),
    score: num(raw.score),
    archived: raw.archivedAt != null,
  };
}

function rows(value: unknown): TaskRow[] {
  return records(value).map(parseTaskRow).filter((row): row is TaskRow => row !== null);
}

function boardShape(value: unknown): BoardView | null {
  const raw = asRecord(value);
  if (!raw || !Array.isArray(raw.lanes)) return null;
  const lanes = records(raw.lanes).map((lane): BoardLane => {
    const laneRows = rows(lane.rows);
    return {
      id: str(lane.id) ?? "",
      label: str(lane.label) ?? str(lane.id) ?? "Lane",
      shown: Math.max(0, num(lane.shown) ?? laneRows.length),
      older: Math.max(0, num(lane.older) ?? 0),
      rowsOmitted: lane.rowsOmitted === true,
      windowed: lane.windowed === true,
      active: lane.active !== false && !["backlog", "done", "archived"].includes(str(lane.id) ?? ""),
      unrecognized: Array.isArray(lane.rows) ? lane.rows.length - laneRows.length : 0,
      rows: laneRows,
    };
  });
  return { lanes, query: str(raw.q), updated: str(raw.updated) };
}

function listShape(value: unknown): TaskListView | null {
  const raw = asRecord(value);
  if (!raw) return null;
  if (Array.isArray(raw.tasks)) return { tasks: rows(raw.tasks), total: num(raw.total), semantic: false };
  if (Array.isArray(raw.results) && raw.mode != null) return { tasks: rows(raw.results), total: num(raw.total), semantic: true };
  return null;
}

function detailShape(value: unknown): TaskDetail | null {
  const raw = asRecord(value);
  const row = parseTaskRow(raw);
  if (!raw || raw.error != null || !row || !row.status) return null;
  return {
    ...row,
    description: str(raw.description),
    response: str(raw.response),
    steps: records(raw.steps).map((step: Json) => ({ title: str(step.title) ?? "Step", status: str(step.status) })),
    checkLinks: Array.isArray(raw.checkLinks) ? raw.checkLinks.length : 0,
  };
}

const CONTEXT_HEADING = /^#\s+(TASK-\d+)\s+[—-]\s+(.+)$/m;

function field(markdown: string, label: string): string | undefined {
  const match = new RegExp(`^\\*\\*${label}:\\*\\*\\s*(.+?)\\s*$`, "m").exec(markdown);
  return match ? match[1] : undefined;
}

function contextShape(value: unknown): TaskContextDoc | null {
  if (typeof value !== "string") return null;
  const heading = CONTEXT_HEADING.exec(value.slice(0, 400));
  if (!heading) return null;
  return {
    shortId: heading[1],
    title: heading[2].trim(),
    status: field(value, "Status"),
    priority: field(value, "Priority"),
    bot: field(value, "Assigned to"),
    markdown: value,
  };
}

export const parseTaskBoard = (raw: unknown) => unwrapToolResult(raw, boardShape);
export const parseTaskList = (raw: unknown) => unwrapToolResult(raw, listShape);
export const parseTaskDetail = (raw: unknown) => unwrapToolResult(raw, value => {
  const wrapper = asRecord(value);
  if (!wrapper || wrapper.error != null || wrapper.isError === true) return null;
  if (wrapper.view === "summary") return detailShape(wrapper.task);
  if (wrapper.view === "detail" && wrapper.path === "/task" && wrapper.offset === 0 &&
    wrapper.next_offset === null && wrapper.encoding === "json" && typeof wrapper.text === "string") {
    try { return detailShape(JSON.parse(wrapper.text)); } catch { return null; }
  }
  return detailShape(wrapper);
});
export const parseTaskContext = (raw: unknown) => unwrapToolResult(raw, contextShape);

type Call = { status?: string; error?: boolean; result?: unknown };

export function taskBoardSummary(call: Call): string | null {
  const board = finishedResult(call, parseTaskBoard);
  if (!board) return null;
  const total = board.lanes.reduce((sum, lane) => sum + lane.shown + lane.older, 0);
  const returned = board.lanes.reduce((sum, lane) => sum + lane.rows.length, 0);
  return `${returned} returned · ${plural(total, "task")} in all`;
}

export function taskListSummary(call: Call): string | null {
  const view = finishedResult(call, parseTaskList);
  if (!view) return null;
  const noun = view.semantic ? "match" : "task";
  const many = view.semantic ? "matches" : "tasks";
  if (view.total != null && view.total > view.tasks.length) return `${view.tasks.length} of ${plural(view.total, noun, many)}`;
  return plural(view.tasks.length, noun, many);
}

function oneTask(task: { shortId: string; title: string; status?: string }): string {
  return [task.shortId, task.status, clip(task.title, 60)].filter(Boolean).join(" · ");
}

export function taskDetailSummary(call: Call): string | null {
  const task = finishedResult(call, parseTaskDetail);
  return task ? oneTask(task) : null;
}

export function taskContextSummary(call: Call): string | null {
  const doc = finishedResult(call, parseTaskContext);
  return doc ? oneTask(doc) : null;
}
