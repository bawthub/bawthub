/**
 * Task tool results (TASK-1556): tasks_board, tasks_list,
 * tasks_search_semantic, tasks_get and tasks_get_context, parsed into view
 * models plus a one-line header summary each. React-free.
 */

import { asRecord, clip, closeJson, everyRow, finishedResult, num, plural, records, str, toolArgs, unwrapToolResult, type Json } from "./parse";
import { reviewOf, type Review } from "./taskReviewResults";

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
  updatedAt?: string;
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
  /** Position in the task's step list, when the result says. */
  index?: number;
  type?: string;
  output?: string;
}

export interface TaskDetail extends TaskRow {
  description?: string;
  response?: string;
  steps: TaskStepRow[];
  /** All steps on the task, when the result shows only some (summary view). */
  stepsTotal?: number;
  checkLinks: number;
  images: number;
  reviews?: number;
}

/**
 * TASK-3342: what one detail page of tasks_get/tasks_get_context holds. A
 * complete JSON page is decoded by its path; a partial page (one slice of a
 * longer value) is shown as the text it is.
 */
export type TaskPageContent =
  | { type: "task"; task: TaskDetail }
  | { type: "steps"; steps: TaskStepRow[] }
  | { type: "images"; refs: string[] }
  | { type: "reviews"; reviews: Review[]; total?: number; more: boolean }
  | { type: "text"; text: string }
  | { type: "value"; value: unknown };

export interface TaskDetailPage {
  path: string;
  /** Character range of this page within the whole value: [offset, end). */
  offset: number;
  end: number;
  totalChars: number;
  /** A later page of this value exists. */
  more: boolean;
  /** A later page of reviews exists (/reviews cursor). */
  nextPage: boolean;
  /** This page is a slice of a JSON value, shown as text. */
  slice: boolean;
  content: TaskPageContent;
}

/** One task read, whichever shape the arguments chose. */
export type TaskRead =
  | { kind: "task"; task: TaskDetail }
  | { kind: "doc"; doc: TaskContextDoc }
  | { kind: "page"; page: TaskDetailPage };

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
    ...(str(raw.updatedAt) ? { updatedAt: str(raw.updatedAt) } : {}),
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

/** Text, or a summary excerpt `{head, tail, complete: false}` joined with an ellipsis. */
function excerpt(value: unknown): string | undefined {
  const text = str(value);
  if (text) return text;
  const cut = asRecord(value);
  const head = typeof cut?.head === "string" ? cut.head : "";
  const tail = typeof cut?.tail === "string" ? cut.tail : "";
  return head || tail ? `${head.trimEnd()}\n…\n${tail.trimStart()}`.trim() : undefined;
}

function stepOf(step: Json, index?: number): TaskStepRow | null {
  const title = excerpt(step.title);
  if (!title) return null;
  return {
    title, status: str(step.status), type: str(step.type), output: excerpt(step.output),
    index: num(step.index) ?? index ?? num(step.orderIndex),
  };
}

/** Count of a list field: the array itself, or the summary's `{total}`. */
function countOf(value: unknown): number | undefined {
  return Array.isArray(value) ? value.length : num(asRecord(value)?.total);
}

function detailShape(value: unknown): TaskDetail | null {
  const raw = asRecord(value);
  const row = raw ? parseTaskRow({ ...raw, title: excerpt(raw.title) }) : null;
  if (!raw || raw.error != null || !row || !row.status) return null;
  // The summary view nests steps as {total, items}; the full task has an array.
  const stepList = Array.isArray(raw.steps) ? raw.steps : asRecord(raw.steps)?.items;
  const steps = records(stepList).map((step, index) => stepOf(step, index) ?? { title: "Step", status: str(step.status) });
  return {
    ...row,
    title: excerpt(raw.title) ?? row.title,
    description: excerpt(raw.description),
    response: excerpt(raw.response),
    blockedReason: excerpt(raw.blockedReason),
    steps,
    stepsTotal: countOf(raw.steps),
    checkLinks: countOf(raw.checkLinks) ?? 0,
    images: countOf(raw.imageUrls) ?? 0,
    reviews: num(asRecord(raw.reviews)?.total),
  };
}

const parts = (path: string) => path.split("/").slice(1);
const isIndex = (part: string | undefined) => part !== undefined && /^\d+$/.test(part);

function pageContent(path: string, value: unknown): TaskPageContent {
  const [root, field, item, ...rest] = parts(path);
  if (path === "/task") {
    const task = detailShape(value);
    if (task) return { type: "task", task };
  }
  if (root === "task" && field === "steps" && rest.length === 0) {
    const one = isIndex(item) ? asRecord(value) : null;
    const step = one ? stepOf(one, Number(item)) : null;
    const steps = item === undefined ? everyRow(value, stepOf) : step ? [step] : null;
    if (steps) return { type: "steps", steps };
  }
  if (root === "task" && field === "imageUrls" && item === undefined && Array.isArray(value) && value.every(ref => typeof ref === "string")) {
    return { type: "images", refs: value as string[] };
  }
  if (root === "reviews" && rest.length === 0) {
    const listing = asRecord(value);
    const list = field === undefined ? listing?.reviews : field === "reviews" && item === undefined ? value : undefined;
    const reviews = field === "reviews" && isIndex(item) ? [reviewOf(value)] : Array.isArray(list) ? list.map(reviewOf) : null;
    if (reviews && reviews.every(review => review !== null)) {
      return { type: "reviews", reviews: reviews as Review[], total: field === undefined ? num(listing?.total) : undefined,
        more: field === undefined && !!str(listing?.nextCursor) };
    }
  }
  return { type: "value", value };
}

/**
 * The start of a JSON value cut off mid-way, kept to the items of its outermost
 * list that arrived whole and closed again: `[{a},{b},{c` reads as `[{a},{b}]`,
 * `{"reviews":[{a},{b` as `{"reviews":[{a}]}`. Null when no item is whole.
 */
export function completeItemsPrefix(text: string): unknown {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let best: { cut: number; depth: number; closers: string } | null = null;
  const itemEnded = (at: number) => {
    if (stack[stack.length - 1] !== "[") return;
    if (best && stack.length > best.depth) return;
    best = { cut: at, depth: stack.length, closers: stack.map(open => (open === "[" ? "]" : "}")).reverse().join("") };
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') { inString = false; itemEnded(i + 1); }
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") stack.push(ch);
    else if (ch === "}" || ch === "]") {
      if (stack.pop() !== (ch === "}" ? "{" : "[")) return null;
      itemEnded(i + 1);
    }
  }
  const found = best as { cut: number; closers: string } | null;
  if (!found) return null;
  try {
    return JSON.parse(text.slice(0, found.cut) + found.closers);
  } catch {
    return null;
  }
}

function pageShape(wrapper: Json): TaskDetailPage | null {
  const path = str(wrapper.path);
  const text = wrapper.text;
  const offset = num(wrapper.offset);
  const totalChars = num(wrapper.total_chars);
  if (!path || typeof text !== "string" || offset === undefined || totalChars === undefined) return null;
  const nextOffset = num(wrapper.next_offset);
  const base = {
    path, offset, end: offset + text.length, totalChars, more: nextOffset !== undefined,
    nextPage: asRecord(wrapper.next_page) !== null,
  };
  const whole = offset === 0 && nextOffset === undefined;
  if (wrapper.encoding === "json" && offset === 0 && !whole) {
    // The first page of a long list: show the items it holds whole; the rest follow on the next page.
    const prefix = completeItemsPrefix(text);
    const content = prefix === null ? null : pageContent(path, prefix);
    if (content && content.type !== "value") return { ...base, slice: false, content };
  }
  if (wrapper.encoding !== "json" || !whole) {
    return { ...base, slice: wrapper.encoding === "json", content: { type: "text", text } };
  }
  try {
    return { ...base, slice: false, content: pageContent(path, JSON.parse(text)) };
  } catch {
    return null;
  }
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
function readShape(value: unknown): TaskRead | null {
  const doc = contextShape(value);
  if (doc) return { kind: "doc", doc };
  const wrapper = asRecord(value);
  if (!wrapper || wrapper.error != null || wrapper.isError === true) return null;
  if (wrapper.view === "summary") {
    const task = detailShape(wrapper.task);
    return task ? { kind: "task", task } : null;
  }
  if (wrapper.view === "detail") {
    const page = pageShape(wrapper);
    return page ? { kind: "page", page } : null;
  }
  const task = detailShape(wrapper);
  return task ? { kind: "task", task } : null;
}

/** tasks_get and tasks_get_context share one read contract: summary, detail page or (older) markdown. */
export const parseTaskRead = (raw: unknown) => unwrapToolResult(raw, readShape);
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
  // The row truncates the name to the room it has.
  return [task.shortId, task.status, clip(task.title, 300)].filter(Boolean).join(" · ");
}

/** "chars 2,601–5,200 of 9,000" for a page that is not the whole value; null otherwise. */
export function pageRange(page: TaskDetailPage): string | null {
  if (page.offset === 0 && !page.more) return null;
  const n = (value: number) => value.toLocaleString("en-US");
  return `chars ${n(page.offset + 1)}–${n(page.end)} of ${n(page.totalChars)}`;
}

function pageCount(content: TaskPageContent): string | null {
  switch (content.type) {
    case "steps": return plural(content.steps.length, "step");
    case "images": return plural(content.refs.length, "image");
    case "reviews": return content.total != null && content.total > content.reviews.length
      ? `${content.reviews.length} of ${plural(content.total, "review")}` : plural(content.reviews.length, "review");
    default: return null;
  }
}

export function taskReadSummary(call: Call & { arguments?: unknown }): string | null {
  const read = finishedResult(call, parseTaskRead);
  if (!read) return null;
  if (read.kind === "task") return oneTask(read.task);
  if (read.kind === "doc") return oneTask(read.doc);
  const { page } = read;
  if (page.content.type === "task" && !pageRange(page)) return oneTask(page.content.task);
  return [askedTask(call), page.path, pageCount(page.content), pageRange(page)].filter(Boolean).join(" · ");
}

function askedTask(call: { arguments?: unknown }): string | null {
  const ref = str(toolArgs(call.arguments).task_id);
  return ref && TASK_ID.test(ref) ? ref : null;
}

const JSON_STRING = String.raw`"(?:[^"\\]|\\.)*"`;
const WHOLE_FIELD = String.raw`\s*${JSON_STRING}\s*:\s*(?:${JSON_STRING}|[\w.+-]+)\s*,`;
/** The plain fields a task read opens with. Each ends in a comma, so none is cut short. */
const READ_OPENING = new RegExp(String.raw`^\s*\{\s*"view"\s*:\s*"(?:summary"\s*,\s*"task"\s*:\s*\{|detail"\s*,)((?:${WHOLE_FIELD})+)`);

function readOpening(value: unknown): Json | null {
  const fields = typeof value === "string" ? READ_OPENING.exec(value)?.[1] : undefined;
  return fields ? asRecord(closeJson(`{${fields}`, "cut")) : null;
}

/** The same line from a preview cut partway (TASK-4673): the number, status and name come before the long fields. */
export function cutTaskReadSummary(call: Call & { arguments?: unknown }): string | null {
  const opening = finishedResult(call, (raw) => readOpening(raw)
    ?? unwrapToolResult(typeof raw === "string" ? closeJson(raw, "cut") : raw, readOpening));
  if (!opening) return null;
  const path = str(opening.path);
  if (path) return [askedTask(call), path].filter(Boolean).join(" · ");
  const shortId = str(opening.shortId);
  const title = str(opening.title);
  return shortId && title ? oneTask({ shortId, title, status: str(opening.status) }) : null;
}
