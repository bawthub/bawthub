import assert from "node:assert/strict";
import test from "node:test";
import { isArchivable } from "./taskArchive";
import {
  ARCHIVED_LANE,
  archiveAllLane,
  archiveAllTargets,
  BACKLOG_LANE,
  BOARD_DRAWERS,
  BOARD_LANES,
  BOARD_VIEWS,
  DEFAULT_UPDATED_WINDOW,
  KANBAN_LANES,
  STATUS_LANES,
  boardFilterCount,
  boardLanes,
  boardLayout,
  boardScopeOf,
  focusOrder,
  groupBoard,
  isClosedLane,
  laneItems,
  laneOf,
  matchesQuery,
  splitByUpdated,
  updatedWindow,
  visibleLanes,
  type BoardLane,
  type BoardRow,
  type BoardScope,
  type UpdatedWindow,
} from "./taskBoard";
import { labelHref } from "./taskLabels";
import { ALL_TASK_ROWS, type TaskRowFilters } from "./taskRowFilters";
import { TASK_STATUS_INFO, TASK_STATUSES, type TaskStatus } from "./taskStatuses";

function row(over: Partial<BoardRow> & Pick<BoardRow, "shortId" | "status">): BoardRow {
  return {
    id: over.shortId,
    title: `Title ${over.shortId}`,
    priority: "NONE",
    updatedAt: "2026-10-01T00:00:00.000Z",
    agentBotId: null,
    project: null,
    ...over,
  };
}

const ids = (groups: Map<string, BoardRow[]>, lane: string) => groups.get(lane)?.map((t) => t.shortId) ?? [];

const lanesById = Object.fromEntries(boardLanes("kanban").map((l) => [l.id, l])) as Record<string, BoardLane>;
const { todo, doing, review, done, blocked, archived: archivedLane } = lanesById;
/** A focused row: rank `rank`, focused at `at`. */
const focused = (shortId: string, status: TaskStatus, rank: number, at = "2026-10-01T00:00:00.000Z") =>
  row({ shortId, status, focusRank: rank, focusedAt: at });

test("home lane links narrow the board without changing hidden-column preferences", () => {
  const params = new URLSearchParams("view=kanban&updated=all&lane=doing");
  const scope = boardScopeOf((key) => params.get(key));
  const hidden = new Set(["doing", "blocked"]);
  const rows = ["IN_PROGRESS", "WAITING", "BUG", "REVIEW"].map((status, i) =>
    row({ shortId: `TASK-${i}`, status: status as TaskStatus }));
  const layout = boardLayout(rows, scope, Date.now(), hidden);
  assert.deepEqual(layout.columns.map((column) => column.lane.id), ["doing"]);
  assert.equal(layout.columns[0].items.length, 1);
  assert.deepEqual([...hidden], ["doing", "blocked"]);
  const empty = boardLayout([], { ...scope, lane: "blocked" }, Date.now(), hidden);
  assert.deepEqual(empty.columns.map((column) => column.lane.id), ["blocked"]);
  assert.equal(empty.columns[0].items.length, 0);
  params.set("lane", "bogus");
  assert.equal(boardScopeOf((key) => params.get(key)).lane, undefined);
  params.set("view", "status");
  params.set("lane", "doing");
  assert.equal(boardScopeOf((key) => params.get(key)).lane, undefined);
});

test("every board task sits in exactly one lane in each view, focused or not, archived or not; the kanban leaves out CANCELLED", () => {
  const statuses = TASK_STATUSES.filter((s) => TASK_STATUS_INFO[s].group !== "hidden");
  for (const view of BOARD_VIEWS) {
    const lanes = boardLanes(view);
    for (const status of statuses) {
      // Only a finished task can be archived (the server's invariant).
      for (const archivedAt of isArchivable(status) ? [null, "2026-10-02T00:00:00.000Z"] : [null]) {
        for (const focusRank of [null, 1]) {
          const task = { status, focusRank, archivedAt };
          const holding = lanes.filter((l) => l.statuses.includes(status)
            && (l.focus === undefined || (l.focus === "focused") === (focusRank !== null))
            && (l.archived === undefined || l.archived === (archivedAt !== null)));
          const offBoard = view === "kanban" && status === "CANCELLED";
          assert.equal(holding.length, offBoard ? 0 : 1, `${view} ${status} ${focusRank} ${archivedAt}`);
          assert.equal(laneOf(lanes, task), holding[0]);
        }
      }
    }
    assert.equal(laneOf(lanes, { status: "DELETED", focusRank: null }), undefined);
  }
});

test("kanban Done holds only unarchived finished work; archived work sits in the Archived drawer under Done", () => {
  assert.deepEqual(BOARD_DRAWERS.kanban.map((d) => [d.lane.id, d.in]), [["backlog", "todo"], ["archived", "done"]]);
  assert.deepEqual(BOARD_DRAWERS.status, []);
  assert.deepEqual(done.statuses, ARCHIVED_LANE.statuses);
  assert.equal(archivedLane, ARCHIVED_LANE);
  const groups = groupBoard([
    row({ shortId: "TASK-1", status: "COMPLETED" }),
    row({ shortId: "TASK-2", status: "FAILED", archivedAt: "2026-10-02T00:00:00.000Z" }),
    row({ shortId: "TASK-3", status: "CANCELLED", archivedAt: "2026-10-03T00:00:00.000Z" }),
    row({ shortId: "TASK-4", status: "CANCELLED" }),
  ], boardLanes("kanban"), "");
  assert.deepEqual(ids(groups, "done"), ["TASK-1"], "cancelled is not done");
  assert.deepEqual(ids(groups, "archived"), ["TASK-2"], "nor is it in the drawer, archived or not");
  // The status view, like every list and the search, still shows archived tasks.
  const status = groupBoard([
    row({ shortId: "TASK-2", status: "FAILED", archivedAt: "2026-10-02T00:00:00.000Z" }),
    row({ shortId: "TASK-5", status: "COMPLETED", archivedAt: "2026-10-02T00:00:00.000Z" }),
  ], boardLanes("status"), "");
  assert.deepEqual([ids(status, "FAILED"), ids(status, "COMPLETED")], [["TASK-2"], ["TASK-5"]]);
  // The drawer follows the time filter too, and shows only while it holds a task.
  assert.equal(ARCHIVED_LANE.windowed, true);
  assert.equal(ARCHIVED_LANE.whenNotEmpty, true);
});

test("kanban: Needs you, Blocked, To do (focused), Doing, Review, Done, and the Backlog and Archived drawers", () => {
  assert.deepEqual(KANBAN_LANES.map((l) => l.id), ["needs-you", "review", "doing", "waiting", "blocked", "todo", "done"]);
  const groups = groupBoard([
    row({ shortId: "TASK-1", status: "QUEUED" }),
    focused("TASK-2", "REFINED", 2),
    focused("TASK-3", "PLANNING", 1),
    row({ shortId: "TASK-4", status: "IN_PROGRESS" }),
    row({ shortId: "TASK-5", status: "REVIEW" }),
    row({ shortId: "TASK-6", status: "BUG" }),
    row({ shortId: "TASK-7", status: "COMPLETED" }),
    row({ shortId: "TASK-8", status: "CANCELLED" }),
    row({ shortId: "TASK-9", status: "DELETED" }),
    row({ shortId: "TASK-10", status: "BLOCKED" }),
    row({ shortId: "TASK-11", status: "NEEDS_USER" }),
  ], boardLanes("kanban"), "");
  assert.deepEqual(ids(groups, "needs-you"), ["TASK-11"], "REVIEW is its coordinator's, not the user's");
  assert.deepEqual(ids(groups, "todo"), ["TASK-3", "TASK-2"]);
  assert.deepEqual(ids(groups, "backlog"), ["TASK-1"]);
  assert.deepEqual(ids(groups, "doing"), ["TASK-4"]);
  assert.deepEqual(ids(groups, "review"), ["TASK-5"]);
  assert.deepEqual(ids(groups, "done"), ["TASK-7"]);
  assert.ok(![...groups.values()].flat().some((t) => t.shortId === "TASK-8"), "CANCELLED is off the kanban");
  assert.deepEqual(ids(groups, "blocked"), ["TASK-6", "TASK-10"]);
});

test("To do lists the focus order: rank, then time focused, then id, whatever the priority", () => {
  const groups = groupBoard([
    { ...focused("TASK-1", "QUEUED", 3), priority: "URGENT" },
    focused("TASK-2", "QUEUED", 1, "2026-10-05T00:00:00.000Z"),
    focused("TASK-3", "QUEUED", 1, "2026-10-02T00:00:00.000Z"),
    focused("TASK-4", "REFINED", 2),
  ], boardLanes("kanban"), "");
  assert.deepEqual(ids(groups, "todo"), ["TASK-3", "TASK-2", "TASK-4", "TASK-1"]);
});

test("Doing lists focused work first in focus order, then the rest by priority and recency", () => {
  const groups = groupBoard([
    row({ shortId: "TASK-1", status: "IN_PROGRESS", priority: "URGENT" }),
    focused("TASK-2", "BUG", 5),
    focused("TASK-3", "IN_PROGRESS", 2),
    row({ shortId: "TASK-4", status: "IN_PROGRESS", priority: "LOW", updatedAt: "2026-10-09T00:00:00Z" }),
    row({ shortId: "TASK-5", status: "IN_PROGRESS", priority: "LOW", updatedAt: "2026-10-01T00:00:00Z" }),
  ], KANBAN_LANES, "");
  assert.deepEqual(ids(groups, "doing"), ["TASK-3", "TASK-1", "TASK-4", "TASK-5"]);
  assert.equal(doing.focusFirst, true);
});

test("BLOCKED has an exception lane in both views (TASK-1368)", () => {
  for (const lanes of Object.values(BOARD_LANES)) {
    const first = lanes.find((l) => l.drop === "BLOCKED")!;
    assert.ok(first.statuses.includes("BLOCKED"));
    assert.equal(first.drop, "BLOCKED");
    // TASK-1380 (the user): an empty Blocked lane costs no width; the popup's status menu still blocks a task.
    assert.equal(first.whenNotEmpty, true);
    assert.equal(isClosedLane(first), false);
  }
  const groups = groupBoard([
    row({ shortId: "TASK-1", status: "BLOCKED", priority: "LOW" }),
    row({ shortId: "TASK-2", status: "BLOCKED", priority: "URGENT" }),
  ], KANBAN_LANES, "");
  assert.deepEqual(ids(groups, "blocked"), ["TASK-2", "TASK-1"]);
  assert.equal(TASK_STATUS_INFO.BLOCKED.group, "open");
});

test("focusOrder is every focused task, by rank, time focused and id", () => {
  assert.deepEqual(focusOrder([
    focused("TASK-3", "IN_PROGRESS", 2),
    row({ shortId: "TASK-1", status: "QUEUED" }),
    focused("TASK-5", "QUEUED", 1, "2026-10-03T00:00:00.000Z"),
    focused("TASK-4", "BLOCKED", 1, "2026-10-02T00:00:00.000Z"),
    focused("TASK-2", "QUEUED", 2),
  ]), ["TASK-4", "TASK-5", "TASK-2", "TASK-3"]);
});

test("reviews sort by oldest entry first; other open lanes sort by priority and recency", () => {
  const groups = groupBoard([
    row({ shortId: "TASK-1", status: "REVIEW", priority: "LOW", updatedAt: "2026-10-05T00:00:00Z" }),
    row({ shortId: "TASK-2", status: "REVIEW", priority: "URGENT", updatedAt: "2026-10-01T00:00:00Z" }),
    row({ shortId: "TASK-3", status: "REVIEW", priority: "LOW", updatedAt: "2026-10-09T00:00:00Z" }),
    row({ shortId: "TASK-4", status: "QUEUED", priority: "LOW", updatedAt: "2026-10-05T00:00:00Z" }),
    row({ shortId: "TASK-5", status: "QUEUED", priority: "HIGH", updatedAt: "2026-10-01T00:00:00Z" }),
  ], boardLanes("kanban"), "");
  assert.deepEqual(ids(groups, "review"), ["TASK-2", "TASK-1", "TASK-3"]);
  assert.deepEqual(ids(groups, "backlog"), ["TASK-5", "TASK-4"]);
});

test("closed lanes list the most recent first, ignoring priority", () => {
  const groups = groupBoard([
    row({ shortId: "TASK-1", status: "COMPLETED", priority: "URGENT", updatedAt: "2026-10-01T00:00:00Z" }),
    row({ shortId: "TASK-2", status: "FAILED", priority: "LOW", updatedAt: "2026-10-09T00:00:00Z" }),
    row({ shortId: "TASK-3", status: "FAILED", updatedAt: "2026-10-05T00:00:00Z" }),
  ], KANBAN_LANES, "");
  assert.deepEqual(ids(groups, "done"), ["TASK-2", "TASK-3", "TASK-1"]);
});

test("matchesQuery covers id, title, project and bot, case-insensitively", () => {
  const task = row({
    shortId: "TASK-42",
    status: "QUEUED",
    title: "Kanban board",
    agentBotId: "alpha",
    project: { id: "p", name: "BawtHub" },
  });
  for (const q of ["task-42", "KANBAN", "bawthub", "ALPHA", "  "]) assert.equal(matchesQuery(task, q), true, q);
  assert.equal(matchesQuery(task, "nope"), false);
});

test("matchesQuery needs every term, in any order; a quoted phrase stays exact", () => {
  const task = row({
    shortId: "TASK-1442",
    status: "QUEUED",
    title: "Context popup: show Claude Code /context category breakdown",
    agentBotId: "al",
  });
  for (const q of ["context breakdown", "BREAKDOWN Context", "popup al", "task-1442 category", '"category breakdown"'])
    assert.equal(matchesQuery(task, q), true, q);
  for (const q of ["context missing", '"context breakdown"', '"breakdown category"'])
    assert.equal(matchesQuery(task, q), false, q);
});

test("the Blocked lane shows only while a matching task is BLOCKED (TASK-1380)", () => {
  const open = [row({ shortId: "TASK-1", status: "IN_PROGRESS" })];
  const withBlocked = [...open, row({ shortId: "TASK-2", status: "BLOCKED", agentBotId: "bravo" })];
  const kanban = (rows: BoardRow[], filters?: TaskRowFilters) =>
    visibleLanes(KANBAN_LANES, groupBoard(rows, KANBAN_LANES, "", filters), new Set()).map((l) => l.id);
  const status = (rows: BoardRow[]) =>
    visibleLanes(STATUS_LANES, groupBoard(rows, STATUS_LANES, ""), new Set()).some((l) => l.id === "BLOCKED");
  // Empty: the other lanes are the whole board.
  assert.deepEqual(kanban(open), ["needs-you", "review", "doing", "waiting", "todo", "done"]);
  assert.equal(status(open), false);
  // A task turns BLOCKED: the lane leads the board again.
  assert.deepEqual(kanban(withBlocked), ["needs-you", "review", "doing", "waiting", "blocked", "todo", "done"]);
  assert.equal(status(withBlocked), true);
  // It counts what the filters show, like every lane: a filtered-out blocked task hides it.
  assert.deepEqual(kanban(withBlocked, { ...ALL_TASK_ROWS, bot: "alpha" }), ["needs-you", "review", "doing", "waiting", "todo", "done"]);
  assert.deepEqual(kanban(withBlocked, { ...ALL_TASK_ROWS, bot: "bravo" }), ["needs-you", "review", "doing", "waiting", "blocked", "todo", "done"]);
});

test("groupBoard applies project, bot and priority filters with the search", () => {
  const p = { id: "p1", name: "BawtHub" };
  const rows = [
    row({ shortId: "TASK-1", status: "QUEUED", agentBotId: "alpha", project: p, priority: "HIGH" }),
    row({ shortId: "TASK-2", status: "QUEUED", agentBotId: "bravo", project: p, priority: "HIGH" }),
    row({ shortId: "TASK-3", status: "QUEUED", agentBotId: "alpha", priority: "LOW" }),
  ];
  const queued = (filters: TaskRowFilters, q = "") => ids(groupBoard(rows, STATUS_LANES, q, filters), "QUEUED");
  assert.deepEqual(queued(ALL_TASK_ROWS), ["TASK-1", "TASK-2", "TASK-3"]);
  assert.deepEqual(queued({ ...ALL_TASK_ROWS, bot: "alpha" }), ["TASK-1", "TASK-3"]);
  assert.deepEqual(queued({ ...ALL_TASK_ROWS, project: "none" }), ["TASK-3"]);
  assert.deepEqual(queued({ ...ALL_TASK_ROWS, project: "p1", priority: "HIGH" }), ["TASK-1", "TASK-2"]);
  assert.deepEqual(queued({ ...ALL_TASK_ROWS, bot: "alpha" }, "task-3"), ["TASK-3"]);
});

test("the time filter keeps tasks updated within the window, in lane order", () => {
  assert.equal(isClosedLane(done), true);
  assert.equal(isClosedLane(todo), false);
  const now = Date.parse("2026-10-24T00:00:00Z");
  const hour = 60 * 60 * 1000;
  const at = (hours: number) => new Date(now - hours * hour).toISOString();
  const groups = groupBoard([
    row({ shortId: "TASK-1", status: "COMPLETED", updatedAt: at(0.5) }),
    row({ shortId: "TASK-2", status: "FAILED", updatedAt: at(3) }),
    row({ shortId: "TASK-3", status: "COMPLETED", updatedAt: at(30) }),
    row({ shortId: "TASK-4", status: "COMPLETED", updatedAt: at(24 * 6) }),
    row({ shortId: "TASK-5", status: "COMPLETED", updatedAt: at(24 * 20) }),
    row({ shortId: "TASK-6", status: "FAILED", updatedAt: at(24 * 90) }),
    // Status-view open lanes sort by priority first, so old and new tasks interleave.
    row({ shortId: "TASK-7", status: "QUEUED", priority: "URGENT", updatedAt: at(24 * 60) }),
    row({ shortId: "TASK-8", status: "QUEUED", priority: "LOW", updatedAt: at(2) }),
  ], [...KANBAN_LANES, ...STATUS_LANES.filter((l) => l.id === "QUEUED")], "");
  const recentIds = (lane: string, w: UpdatedWindow) => {
    const { recent, older } = splitByUpdated(groups.get(lane)!, now, w);
    return [recent.map((t) => t.shortId).join(","), older];
  };
  assert.deepEqual(recentIds("done", "1h"), ["TASK-1", 5]);
  assert.deepEqual(recentIds("done", "6h"), ["TASK-1,TASK-2", 4]);
  assert.deepEqual(recentIds("done", "24h"), ["TASK-1,TASK-2", 4]);
  assert.deepEqual(recentIds("done", "48h"), ["TASK-1,TASK-2,TASK-3", 3]);
  assert.deepEqual(recentIds("done", "7d"), ["TASK-1,TASK-2,TASK-3,TASK-4", 2]);
  assert.deepEqual(recentIds("done", "30d"), ["TASK-1,TASK-2,TASK-3,TASK-4,TASK-5", 1]);
  assert.deepEqual(recentIds("done", "all"), ["TASK-1,TASK-2,TASK-3,TASK-4,TASK-5,TASK-6", 0]);
  assert.deepEqual(recentIds("QUEUED", "7d"), ["TASK-8", 1]);
  assert.deepEqual(recentIds("QUEUED", "all"), ["TASK-7,TASK-8", 0]);
  assert.equal(updatedWindow("bogus").id, DEFAULT_UPDATED_WINDOW);
  assert.equal(updatedWindow(null).id, "7d");
});

test("kanban: only Done and Backlog follow the time filter; every status-view lane does", () => {
  assert.deepEqual(KANBAN_LANES.filter((l) => l.windowed).map((l) => l.id), ["done"]);
  assert.equal(BACKLOG_LANE.windowed, true);
  assert.equal(STATUS_LANES.every((l) => l.windowed), true);
  const now = Date.parse("2026-10-24T00:00:00Z");
  const stale = [focused("TASK-1", "QUEUED", 1, "2025-01-01T00:00:00Z"), row({ shortId: "TASK-2", status: "IN_PROGRESS", updatedAt: "2025-01-01T00:00:00Z" })];
  for (const l of [todo, doing, review, blocked]) assert.deepEqual(laneItems(l, stale, now, "1h"), { recent: stale, older: 0 }, l.id);
  assert.deepEqual(laneItems(done, stale, now, "1h"), { recent: [], older: 2 });
  const backlog = [row({ shortId: "TASK-3", status: "QUEUED", updatedAt: "2025-01-01T00:00:00Z" }), row({ shortId: "TASK-4", status: "QUEUED", updatedAt: "2026-10-23T23:30:00Z" })];
  assert.deepEqual(laneItems(BACKLOG_LANE, backlog, now, "1h"), { recent: [backlog[1]], older: 1 });
  assert.deepEqual(laneItems(BACKLOG_LANE, backlog, now, "all"), { recent: backlog, older: 0 });
});

// ── TASK-1460: the board's URL state and layout, shared by the page and GET /api/tasks/board ──

const params = (query: string) => {
  const p = new URLSearchParams(query);
  return boardScopeOf((key) => p.get(key));
};

test("boardScopeOf reads the board URL, defaulting what is missing or unknown", () => {
  assert.deepEqual(params(""), { view: "kanban", updated: "default", query: "", filters: ALL_TASK_ROWS });
  assert.deepEqual(params("view=status&updated=24h&q=board&bot=alpha&project=none&priority=HIGH"), {
    view: "status", updated: "24h", query: "board", filters: { project: "none", bot: "alpha", priority: "HIGH" },
  });
  assert.deepEqual(params("view=grid&updated=forever"), params(""));
});

test("boardFilterCount counts project, priority and time filters changed from the defaults (TASK-1514)", () => {
  assert.equal(boardFilterCount(params("")), 0);
  assert.equal(boardFilterCount(params("view=status&q=board")), 0);
  // An explicit 7d window overrides Done's default, so it counts.
  assert.equal(boardFilterCount(params("updated=7d")), 1);
  assert.equal(boardFilterCount(params("updated=all")), 1);
  assert.equal(boardFilterCount(params("project=none&priority=HIGH&updated=7d")), 3);
  // The agent filter is the fleet strip's, not the toolbar's.
  assert.equal(boardFilterCount(params("bot=alpha")), 0);
});

const NOW = Date.parse("2026-10-24T00:00:00Z");
const RECENT = "2026-10-23T12:00:00.000Z";
const OLD = "2026-09-01T00:00:00.000Z";
const kanban: BoardScope = { view: "kanban", updated: "7d", query: "", filters: ALL_TASK_ROWS };
const shape = (columns: ReturnType<typeof boardLayout>["columns"]) =>
  columns.map((c) => [c.lane.id, c.items.map((t) => t.shortId), c.older, c.drawers.map((d) => [d.lane.id, d.items.map((t) => t.shortId), d.older])]);

test("boardLayout: the columns in order, each with its cards, older count and shown drawers", () => {
  const rows = [
    focused("TASK-1", "QUEUED", 1),
    row({ shortId: "TASK-2", status: "QUEUED", updatedAt: RECENT }),
    row({ shortId: "TASK-3", status: "QUEUED", updatedAt: OLD }),
    row({ shortId: "TASK-4", status: "IN_PROGRESS", updatedAt: OLD }),
    row({ shortId: "TASK-5", status: "COMPLETED", updatedAt: RECENT }),
    row({ shortId: "TASK-6", status: "COMPLETED", updatedAt: OLD }),
    row({ shortId: "TASK-7", status: "FAILED", updatedAt: OLD, archivedAt: OLD }),
  ];
  const { columns, slices } = boardLayout(rows, kanban, NOW);
  assert.deepEqual(shape(columns), [
    ["needs-you", [], 0, []],
    ["review", [], 0, []],
    ["doing", ["TASK-4"], 0, []],
    ["waiting", [], 0, []],
    ["todo", ["TASK-1"], 0, [["backlog", ["TASK-2"], 1]]],
    // Archived holds only an older task: the drawer is not shown.
    ["done", ["TASK-5"], 1, []],
  ]);
  assert.deepEqual([...slices.keys()], boardLanes("kanban").map((l) => l.id));
  assert.deepEqual([slices.get("archived")!.items, slices.get("archived")!.older], [[], 1]);
  // With any time, the archived task shows, and so does its drawer.
  const all = boardLayout(rows, { ...kanban, updated: "all" }, NOW);
  assert.deepEqual(all.columns.at(-1)!.drawers.map((d) => [d.lane.id, d.items.map((t) => t.shortId)]), [["archived", ["TASK-7"]]]);
});

test("inbox uses status entry, not edit time; expanding Done leaves backlog and review unchanged", () => {
  const rows = [
    row({ shortId: "TASK-1", status: "REVIEW", updatedAt: RECENT, statusSince: OLD, priority: "LOW" }),
    row({ shortId: "TASK-2", status: "REVIEW", updatedAt: RECENT, statusSince: RECENT, priority: "URGENT" }),
    row({ shortId: "TASK-3", status: "COMPLETED", updatedAt: RECENT, statusSince: OLD }),
    row({ shortId: "TASK-4", status: "COMPLETED", updatedAt: RECENT, statusSince: RECENT }),
    row({ shortId: "TASK-5", status: "QUEUED", updatedAt: OLD }),
  ];
  const scope = { ...kanban, updated: "24h" as const };
  const regular = boardLayout(rows, scope, NOW).slices;
  const expanded = boardLayout(rows, scope, NOW, new Set(), true).slices;
  assert.deepEqual(regular.get("review")?.items.map((t) => t.shortId), ["TASK-1", "TASK-2"]);
  assert.deepEqual(regular.get("done")?.items.map((t) => t.shortId), ["TASK-4"]);
  assert.equal(regular.get("done")?.older, 1);
  assert.deepEqual(expanded.get("done")?.items.map((t) => t.shortId), ["TASK-4", "TASK-3"]);
  assert.deepEqual(expanded.get("backlog"), regular.get("backlog"));
});

test("boardLayout applies the search, the filters and the user's hidden columns", () => {
  const rows = [
    row({ shortId: "TASK-1", status: "BLOCKED", agentBotId: "alpha" }),
    row({ shortId: "TASK-2", status: "REVIEW", agentBotId: "bravo", title: "board read" }),
  ];
  assert.deepEqual(boardLayout(rows, kanban, NOW).columns.map((c) => c.lane.id), ["needs-you", "review", "doing", "waiting", "blocked", "todo", "done"]);
  const bravo = boardLayout(rows, { ...kanban, filters: { ...ALL_TASK_ROWS, bot: "bravo" } }, NOW);
  assert.deepEqual(bravo.columns.map((c) => c.lane.id), ["needs-you", "review", "doing", "waiting", "todo", "done"]);
  assert.deepEqual(boardLayout(rows, { ...kanban, query: "board read" }, NOW).columns.flatMap((c) => c.items.map((t) => t.shortId)), ["TASK-2"]);
  assert.deepEqual(boardLayout(rows, kanban, NOW, new Set(["review"])).columns.map((c) => c.lane.id), ["needs-you", "doing", "waiting", "blocked", "todo", "done"]);
  const status = boardLayout(rows, { ...kanban, view: "status", updated: "all" }, NOW);
  assert.deepEqual(status.columns.map((c) => c.lane.id), [
    "BLOCKED", "QUEUED", "PLANNING", "REFINED", "IN_PROGRESS", "REVIEW", "NEEDS_USER", "COMPLETED", "CANCELLED",
  ]);
});

test("TASK-1679 archiveAllTargets: the kanban Done lane under search and filters, any age", () => {
  const scope = (over: Partial<BoardScope> = {}): BoardScope => ({
    view: "kanban", updated: "1h", query: "", filters: ALL_TASK_ROWS, ...over,
  });
  const rows = [
    row({ shortId: "TASK-1", status: "COMPLETED", updatedAt: "2020-01-01T00:00:00.000Z", agentBotId: "vex" }),
    row({ shortId: "TASK-2", status: "FAILED", agentBotId: "nova" }),
    row({ shortId: "TASK-3", status: "CANCELLED" }),
    row({ shortId: "TASK-4", status: "COMPLETED", archivedAt: "2026-01-01T00:00:00.000Z" }),
    row({ shortId: "TASK-5", status: "IN_PROGRESS" }),
    row({ shortId: "TASK-6", status: "REVIEW" }),
  ];
  const ids = (s: BoardScope) => archiveAllTargets(rows, s).map((r) => r.shortId).sort();
  // The 1h window would hide TASK-1; Archive all ignores it.
  assert.deepEqual(ids(scope()), ["TASK-1", "TASK-2"]);
  assert.deepEqual(ids(scope({ filters: { ...ALL_TASK_ROWS, bot: "vex" } })), ["TASK-1"]);
  assert.deepEqual(ids(scope({ query: "TASK-2" })), ["TASK-2"]);
  assert.deepEqual(ids(scope({ view: "status" })), []);
  assert.equal(archiveAllLane("kanban")?.id, "done");
  assert.equal(archiveAllLane("status"), undefined);
  for (const r of archiveAllTargets(rows, scope())) assert.ok(isArchivable(r.status));
});

test("labels narrow the board by filter, by label: and by plain words", () => {
  const rows = [
    row({ shortId: "TASK-1", status: "QUEUED", title: "Dark mode", focusRank: 1, labels: ["bot idea", "phone"] }),
    row({ shortId: "TASK-2", status: "QUEUED", title: "Phone rings", focusRank: 2 }),
  ];
  const found = (query: string) => rows.filter((r) => matchesQuery(r, query)).map((r) => r.shortId);
  assert.deepEqual(found("phone"), ["TASK-1", "TASK-2"]);
  assert.deepEqual(found("label:phone"), ["TASK-1"]);
  assert.deepEqual(found('dark label:"Bot Idea"'), ["TASK-1"]);
  assert.deepEqual(found('rings label:"bot idea"'), []);
  const params = new URLSearchParams("view=kanban&updated=all&label=Phone");
  const scope = boardScopeOf((key) => params.get(key));
  assert.equal(boardFilterCount({ ...scope, updated: "default" }), 1);
  const todoLane = boardLayout(rows, scope, Date.now()).columns.find((c) => c.lane.id === "todo");
  assert.deepEqual(todoLane?.items.map((t) => t.shortId), ["TASK-1"]);
});

test("a label named all filters like any other, archiving included", () => {
  const rows = [
    row({ shortId: "TASK-1", status: "COMPLETED", labels: ["all"] }),
    row({ shortId: "TASK-2", status: "COMPLETED", labels: ["voice"] }),
  ];
  const params = new URL(labelHref({ pathname: "/tasks/board", search: "?updated=all" }, "all"), "http://x").searchParams;
  const scope = boardScopeOf((k) => params.get(k));
  assert.equal(scope.filters.label, "all");
  assert.equal(boardFilterCount(scope), 2);
  assert.deepEqual(archiveAllTargets(rows, scope).map((r) => r.shortId), ["TASK-1"]);
  assert.equal(boardScopeOf(() => "").filters.label, undefined);
});
