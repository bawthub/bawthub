import assert from "node:assert/strict";
import test from "node:test";
import type { TaskStatus } from "@/app/tasks/api";
import { ALL_TASK_ROWS } from "@/lib/taskRowFilters";
import {
  ARCHIVED_LANE,
  BACKLOG_LANE,
  BOARD_DRAWERS,
  BOARD_LANES,
  BOARD_VIEWS,
  KANBAN_LANES,
  STATUS_LANES,
  boardLanes,
  boardLayout,
  groupBoard,
  visibleLanes,
  type BoardLane,
  type BoardScope,
} from "@/lib/taskBoard";
import type { AllTasksRow } from "../_components/useTasksGrid";
import {
  DEFAULT_HIDDEN_LANES,
  DRAWER_HINTS,
  applyMove,
  archiveAllPrompt,
  archiveToggle,
  canHideLane,
  columnCards,
  dropIntent,
  focusSlot,
  laneLook,
  movedArchivedAt,
  openTasksByBot,
  withArchived,
} from "./boardModel";

function row(over: Partial<AllTasksRow> & Pick<AllTasksRow, "shortId" | "status">): AllTasksRow {
  return {
    id: over.shortId,
    title: `Title ${over.shortId}`,
    priority: "NONE",
    updatedAt: "2026-10-01T00:00:00.000Z",
    agentBotId: null,
    project: null,
    ...over,
  } as AllTasksRow;
}

const lanesById = Object.fromEntries(boardLanes("kanban").map((l) => [l.id, l])) as Record<string, BoardLane>;
const { todo, doing, review, done, blocked } = lanesById;
/** A focused row: rank `rank`, focused at `at`. */
const focused = (shortId: string, status: TaskStatus, rank: number, at = "2026-10-01T00:00:00.000Z") =>
  row({ shortId, status, focusRank: rank, focusedAt: at });

test("39 waiting cards and one bug do not inflate Doing", () => {
  const rows = [
    ...Array.from({ length: 39 }, (_, i) => row({ shortId: `TASK-${i + 1}`, status: "WAITING", agentBotId: "owner" })),
    row({ shortId: "TASK-40", status: "BUG" }),
  ];
  const layout = boardLayout(rows, { view: "kanban", query: "", updated: "all", filters: ALL_TASK_ROWS }, 0);
  assert.deepEqual(layout.slices.get("doing")!.items, []);
  assert.equal(layout.slices.get("waiting")!.items.length, 39);
  assert.deepEqual(layout.slices.get("blocked")!.items.map((task) => task.shortId), ["TASK-40"]);
  assert.equal(openTasksByBot(layout.columns).get("owner"), 39);
});

test("a card's archive button: Done archives, the Archived drawer unarchives, other lanes have none", () => {
  assert.equal(archiveToggle(done), true);
  assert.equal(archiveToggle(ARCHIVED_LANE), false);
  for (const l of [...KANBAN_LANES.filter((k) => k !== done), BACKLOG_LANE, ...STATUS_LANES]) {
    assert.equal(archiveToggle(l), undefined, l.id);
  }
});

test("a drop on the Archived drawer archives (finishing open work); on Done unarchives; elsewhere leaves it to the status", () => {
  const live = row({ shortId: "TASK-1", status: "COMPLETED" });
  const shelved = row({ shortId: "TASK-2", status: "FAILED", archivedAt: "2026-10-02T00:00:00.000Z" });
  const open = row({ shortId: "TASK-3", status: "IN_PROGRESS" });
  assert.deepEqual(dropIntent(ARCHIVED_LANE, live, []), { archived: true });
  assert.deepEqual(dropIntent(ARCHIVED_LANE, open, []), { status: "COMPLETED", archived: true });
  assert.equal(dropIntent(ARCHIVED_LANE, shelved, []), null);
  assert.deepEqual(dropIntent(done, shelved, []), { archived: false });
  assert.equal(dropIntent(done, live, []), null);
  assert.deepEqual(dropIntent(todo, shelved, []), { status: "QUEUED", focus: { on: true, placement: "bottom" } });
  const completed = STATUS_LANES.find((l) => l.id === "COMPLETED")!;
  assert.deepEqual(dropIntent(completed, shelved, []), { status: "COMPLETED" });
});

test("applyMove archives without touching updatedAt, keeps the first archivedAt, and reopening unarchives", () => {
  const at = "2026-10-09T00:00:00.000Z";
  const rows = [
    row({ shortId: "TASK-1", status: "COMPLETED" }),
    row({ shortId: "TASK-2", status: "FAILED", archivedAt: "2026-10-02T00:00:00.000Z" }),
  ];
  const archived = applyMove(rows, "TASK-1", { archived: true }, at);
  assert.deepEqual([archived[0].archivedAt, archived[0].updatedAt], [at, rows[0].updatedAt]);
  assert.equal(archived[1], rows[1]);
  assert.equal(applyMove(rows, "TASK-2", { archived: true }, at), rows, "re-archiving changes nothing");
  assert.equal(applyMove(rows, "TASK-1", { archived: false }, at), rows, "unarchiving an unarchived task changes nothing");
  assert.equal(applyMove(rows, "TASK-2", { archived: false }, at)[1].archivedAt, null);
  const moved = applyMove(rows, "TASK-2", { status: "CANCELLED" }, at)[1];
  assert.deepEqual([moved.status, moved.archivedAt], ["CANCELLED", "2026-10-02T00:00:00.000Z"], "finished to finished keeps it");
  const reopened = applyMove(rows, "TASK-2", { status: "QUEUED" }, at)[1];
  assert.deepEqual([reopened.status, reopened.archivedAt, reopened.updatedAt], ["QUEUED", null, at]);
  const shelved = applyMove(rows, "TASK-1", { status: "FAILED", archived: true }, at)[0];
  assert.deepEqual([shelved.status, shelved.archivedAt], ["FAILED", at]);
  assert.equal(movedArchivedAt({ archivedAt: null }, "QUEUED", true, at), null, "an open status never holds an archive");
});

test("a drop on Blocked blocks (TASK-1368), and is a no-op for a blocked task", () => {
  for (const lanes of Object.values(BOARD_LANES)) {
    const first = lanes.find((l) => l.drop === "BLOCKED")!;
    assert.deepEqual(dropIntent(first, row({ shortId: "TASK-1", status: "IN_PROGRESS" }), []), { status: "BLOCKED" });
    assert.equal(dropIntent(first, row({ shortId: "TASK-1", status: "BLOCKED" }), []), null);
  }
});

test("a status drop takes the lane's status, and is a no-op inside the same lane", () => {
  const at = (status: TaskStatus) => row({ shortId: "TASK-1", status });
  assert.deepEqual(dropIntent(doing, at("QUEUED"), []), { status: "IN_PROGRESS" });
  assert.deepEqual(dropIntent(done, at("IN_PROGRESS"), []), { status: "COMPLETED" });
  assert.deepEqual(dropIntent(review, at("IN_PROGRESS"), []), { status: "REVIEW" });
  assert.deepEqual(dropIntent(doing, at("REVIEW"), []), { status: "IN_PROGRESS" });
  assert.equal(dropIntent(done, at("FAILED"), []), null);
  assert.equal(dropIntent(blocked, at("BUG"), []), null);
  assert.deepEqual(dropIntent(lanesById.waiting, at("IN_PROGRESS"), []), { status: "WAITING" });
  const statusReview = STATUS_LANES.find((l) => l.id === "REVIEW")!;
  assert.deepEqual(dropIntent(statusReview, at("IN_PROGRESS"), []), { status: "REVIEW" });
  // The status view never touches focus.
  const statusQueued = STATUS_LANES.find((l) => l.id === "QUEUED")!;
  assert.deepEqual(dropIntent(statusQueued, focused("TASK-1", "IN_PROGRESS", 1), ["TASK-1"]), { status: "QUEUED" });
});

test("a drop beside a card that is not in focus goes after the last focused one", () => {
  const order = ["TASK-1", "TASK-2"];
  const on = (anchorId: string) => ({ placement: "before" as const, anchorId });
  assert.deepEqual(focusSlot(on("TASK-8"), "TASK-9", order), { placement: "after", anchorId: "TASK-2" });
  assert.equal(focusSlot(on("TASK-8"), "TASK-9", []), null, "nothing in focus: the bottom");
  assert.deepEqual(focusSlot(on("TASK-1"), "TASK-9", order), on("TASK-1"));
  assert.equal(dropIntent(todo, row({ shortId: "TASK-9", status: "QUEUED" }), order, focusSlot(on("TASK-9"), "TASK-9", order)), null, "onto itself");
});

test("a drop on To do focuses at the slot; on Backlog unfocuses; other lanes keep focus", () => {
  const order = ["TASK-1", "TASK-2", "TASK-3"];
  const fresh = row({ shortId: "TASK-9", status: "QUEUED" });
  assert.deepEqual(dropIntent(todo, fresh, order), { focus: { on: true, placement: "bottom" } });
  assert.deepEqual(dropIntent(todo, fresh, order, { placement: "before", anchorId: "TASK-2" }),
    { focus: { on: true, placement: "before", anchorId: "TASK-2" } });
  // From Doing: back to not started and into the order, in one PATCH.
  assert.deepEqual(dropIntent(todo, row({ shortId: "TASK-9", status: "IN_PROGRESS" }), order, { placement: "after", anchorId: "TASK-3" }),
    { status: "QUEUED", focus: { on: true, placement: "after", anchorId: "TASK-3" } });
  // A focused card moved within To do; dropped where it already is, nothing.
  const two = focused("TASK-2", "QUEUED", 2);
  assert.deepEqual(dropIntent(todo, two, order, { placement: "after", anchorId: "TASK-3" }),
    { focus: { on: true, placement: "after", anchorId: "TASK-3" } });
  assert.equal(dropIntent(todo, two, order, { placement: "after", anchorId: "TASK-1" }), null);
  assert.equal(dropIntent(todo, two, order, { placement: "before", anchorId: "TASK-3" }), null);
  assert.equal(dropIntent(todo, two, order, { placement: "after", anchorId: "TASK-2" }), null, "onto itself");
  assert.equal(dropIntent(todo, two, order), null, "empty space, nothing to anchor to");
  // A focused card from Doing keeps its place when dropped with nothing to anchor to.
  assert.deepEqual(dropIntent(todo, focused("TASK-2", "IN_PROGRESS", 2), order), { status: "QUEUED" });
  // Backlog.
  assert.deepEqual(dropIntent(BACKLOG_LANE, two, order), { focus: { on: false } });
  assert.deepEqual(dropIntent(BACKLOG_LANE, focused("TASK-2", "IN_PROGRESS", 2), order), { status: "QUEUED", focus: { on: false } });
  assert.equal(dropIntent(BACKLOG_LANE, fresh, order), null);
  // Doing, Review, Done and Blocked leave focus to the server's status rules.
  assert.deepEqual(dropIntent(doing, two, order), { status: "IN_PROGRESS" });
  assert.deepEqual(dropIntent(done, two, order), { status: "COMPLETED" });
  assert.deepEqual(dropIntent(blocked, two, order), { status: "BLOCKED" });
});

test("applyMove carries the reason into BLOCKED and clears it on the way out", () => {
  const rows = [row({ shortId: "TASK-1", status: "IN_PROGRESS" })];
  const blockedRows = applyMove(rows, "TASK-1", { status: "BLOCKED" }, "t1", "Approve the migration");
  assert.equal(blockedRows[0].blockedReason, "Approve the migration");
  const resumed = applyMove(blockedRows, "TASK-1", { status: "IN_PROGRESS" }, "t2");
  assert.equal(resumed[0].blockedReason, null);
});

test("applyMove moves one task and stamps it, leaving the input untouched", () => {
  const rows = [
    row({ shortId: "TASK-1", status: "QUEUED" }),
    row({ shortId: "TASK-2", status: "QUEUED" }),
  ];
  const moved = applyMove(rows, "TASK-2", { status: "IN_PROGRESS" }, "2026-10-24T00:00:00.000Z");
  assert.deepEqual(moved.map((t) => [t.shortId, t.status]), [["TASK-1", "QUEUED"], ["TASK-2", "IN_PROGRESS"]]);
  assert.equal(moved[1].updatedAt, "2026-10-24T00:00:00.000Z");
  assert.equal(rows[1].status, "QUEUED");
  assert.equal(applyMove(rows, "TASK-1", { status: "QUEUED" }, "x"), rows);
  assert.equal(applyMove(rows, "TASK-9", { status: "REVIEW" }, "x"), rows);
});

const ranked = (rows: readonly AllTasksRow[]) =>
  rows.filter((t) => t.focusRank != null).sort((a, b) => a.focusRank! - b.focusRank!).map((t) => `${t.shortId}:${t.focusRank}`);

test("applyMove places by the visible anchor and keeps hidden focused tasks in their order", () => {
  // TASK-2 is focused but hidden from To do (it is in Doing, or filtered out).
  const rows = [
    focused("TASK-1", "QUEUED", 1),
    focused("TASK-2", "IN_PROGRESS", 2),
    focused("TASK-3", "QUEUED", 3),
    row({ shortId: "TASK-9", status: "QUEUED" }),
  ];
  const before3 = applyMove(rows, "TASK-9", { focus: { on: true, placement: "before", anchorId: "TASK-3" } }, "now");
  assert.deepEqual(ranked(before3), ["TASK-1:1", "TASK-2:2", "TASK-9:3", "TASK-3:4"]);
  const after1 = applyMove(rows, "TASK-9", { focus: { on: true, placement: "after", anchorId: "TASK-1" } }, "now");
  assert.deepEqual(ranked(after1), ["TASK-1:1", "TASK-9:2", "TASK-2:3", "TASK-3:4"]);
  // First and last slots, and an empty order.
  assert.deepEqual(ranked(applyMove(rows, "TASK-9", { focus: { on: true, placement: "before", anchorId: "TASK-1" } }, "now")),
    ["TASK-9:1", "TASK-1:2", "TASK-2:3", "TASK-3:4"]);
  assert.deepEqual(ranked(applyMove(rows, "TASK-9", { focus: { on: true, placement: "after", anchorId: "TASK-3" } }, "now")),
    ["TASK-1:1", "TASK-2:2", "TASK-3:3", "TASK-9:4"]);
  assert.deepEqual(ranked(applyMove([rows[3]], "TASK-9", { focus: { on: true, placement: "bottom" } }, "now")), ["TASK-9:1"]);
  // A newcomer is stamped focused now; a moved task keeps its focusedAt and its updatedAt.
  const joined = before3.find((t) => t.id === "TASK-9")!;
  assert.equal(joined.focusedAt, "now");
  assert.equal(joined.updatedAt, rows[3].updatedAt);
  const moved = applyMove(rows, "TASK-3", { focus: { on: true, placement: "top" } }, "now");
  assert.deepEqual(ranked(moved), ["TASK-3:1", "TASK-1:2", "TASK-2:3"]);
  assert.equal(moved.find((t) => t.id === "TASK-3")!.focusedAt, rows[2].focusedAt);
  assert.equal(moved.find((t) => t.id === "TASK-3")!.updatedAt, rows[2].updatedAt);
  // A stale anchor changes nothing; the server's 409 decides.
  assert.equal(applyMove(rows, "TASK-9", { focus: { on: true, placement: "after", anchorId: "TASK-7" } }, "now"), rows);
});

test("applyMove unfocuses densely, and a finishing status clears focus", () => {
  const rows = [focused("TASK-1", "QUEUED", 1), focused("TASK-2", "IN_PROGRESS", 2), focused("TASK-3", "QUEUED", 3)];
  const off = applyMove(rows, "TASK-1", { focus: { on: false } }, "now");
  assert.deepEqual(ranked(off), ["TASK-2:1", "TASK-3:2"]);
  assert.equal(off[0].focusedAt, null);
  for (const status of ["COMPLETED", "FAILED", "CANCELLED"] as const) {
    const finished = applyMove(rows, "TASK-2", { status }, "now");
    assert.deepEqual(ranked(finished), ["TASK-1:1", "TASK-3:2"], status);
    assert.equal(finished[1].focusRank, null);
  }
  // Open statuses keep focus, combined with a placement in one move.
  const back = applyMove(rows, "TASK-2", { status: "QUEUED", focus: { on: true, placement: "top" } }, "now");
  assert.deepEqual(ranked(back), ["TASK-2:1", "TASK-1:2", "TASK-3:3"]);
  assert.equal(back[1].status, "QUEUED");
  assert.equal(applyMove(rows, "TASK-2", { status: "BLOCKED" }, "now", "why")[1].focusRank, 2);
});

test("status view: exception lanes only when non-empty, cancelled hidden by default", () => {
  const groups = groupBoard([row({ shortId: "TASK-1", status: "BUG" })], STATUS_LANES, "");
  const defaults = new Set(DEFAULT_HIDDEN_LANES.status);
  assert.deepEqual(visibleLanes(STATUS_LANES, groups, defaults).map((l) => l.id), [
    "QUEUED", "PLANNING", "REFINED", "IN_PROGRESS", "REVIEW", "NEEDS_USER", "COMPLETED", "BUG",
  ]);
  assert.deepEqual(visibleLanes(STATUS_LANES, new Map(), new Set()).slice(-1).map((l) => l.id), ["CANCELLED"]);
  assert.equal(visibleLanes(STATUS_LANES, new Map(), defaults).some((l) => l.id === "FAILED"), false);
});

test("visibleLanes drops hidden lanes, kanban lanes but Blocked show even when empty", () => {
  const groups = groupBoard([row({ shortId: "TASK-1", status: "BUG" })], STATUS_LANES, "");
  assert.deepEqual(
    visibleLanes(STATUS_LANES, groups, new Set(["PLANNING", "REFINED", "BUG", "CANCELLED"])).map((l) => l.id),
    ["QUEUED", "IN_PROGRESS", "REVIEW", "NEEDS_USER", "COMPLETED"],
  );
  assert.deepEqual(visibleLanes(KANBAN_LANES, new Map(), new Set(DEFAULT_HIDDEN_LANES.kanban)).map((l) => l.id), [
    "needs-you", "review", "doing", "waiting", "todo", "done",
  ]);
  assert.deepEqual(visibleLanes(KANBAN_LANES, new Map(), new Set(["done"])).map((l) => l.id), ["needs-you", "review", "doing", "waiting", "todo"]);
});

test("canHideLane keeps one lane that renders even when empty", () => {
  // Codex r4: everything hidden but an empty FAILED lane rendered no lanes.
  const allBut = (...keep: string[]) => new Set(STATUS_LANES.map((l) => l.id).filter((id) => !keep.includes(id)));
  assert.equal(canHideLane(STATUS_LANES, allBut("QUEUED", "FAILED"), "QUEUED"), false);
  assert.equal(canHideLane(STATUS_LANES, allBut("QUEUED", "FAILED"), "FAILED"), true);
  assert.equal(canHideLane(STATUS_LANES, allBut("QUEUED", "REVIEW"), "QUEUED"), true);
  assert.equal(canHideLane(KANBAN_LANES, new Set(["blocked", "todo", "doing", "needs-you", "review", "waiting"]), "done"), false);
  assert.equal(canHideLane(KANBAN_LANES, new Set(), "done"), true);
  // A save from before the guard still renders lanes.
  const stale = allBut("FAILED");
  assert.deepEqual(
    visibleLanes(STATUS_LANES, new Map(), stale).map((l) => l.id),
    ["QUEUED", "PLANNING", "REFINED", "IN_PROGRESS", "REVIEW", "NEEDS_USER", "COMPLETED", "CANCELLED"],
  );
});

const boardNow = Date.parse("2026-10-29T22:00:00.000Z");
const boardScope = (view: "kanban" | "status"): BoardScope => ({
  view, query: "", updated: "7d", filters: { project: "all", bot: "all", priority: "all" },
});

test("fleet counts only open cards in rendered columns and drawers", () => {
  const rows = [
    row({ shortId: "TASK-1", status: "IN_PROGRESS", agentBotId: "alpha", updatedAt: "2026-10-29T00:00:00.000Z" }),
    row({ shortId: "TASK-2", status: "QUEUED", agentBotId: "alpha", updatedAt: "2026-10-29T00:00:00.000Z" }),
    row({ shortId: "TASK-3", status: "IN_PROGRESS", agentBotId: null }),
    row({ shortId: "TASK-4", status: "REVIEW", agentBotId: "bravo", updatedAt: "2026-10-29T00:00:00.000Z" }),
    row({ shortId: "TASK-5", status: "COMPLETED", agentBotId: "bravo" }),
    row({ shortId: "TASK-6", status: "CANCELLED", agentBotId: "alpha" }),
    row({ shortId: "TASK-7", status: "BLOCKED", agentBotId: "charlie", updatedAt: "2026-10-29T00:00:00.000Z" }),
  ];
  const layout = boardLayout(rows, boardScope("kanban"), boardNow);
  assert.deepEqual([...openTasksByBot(layout.columns)], [["bravo", 1], ["alpha", 2], ["charlie", 1]]);
});

test("a column counts every card it lists: To do's focused and off-focus cards, not its other drawers", () => {
  const rows = [
    focused("TASK-1", "QUEUED", 1),
    row({ shortId: "TASK-2", status: "QUEUED" }),
    row({ shortId: "TASK-3", status: "REFINED" }),
    row({ shortId: "TASK-4", status: "IN_PROGRESS" }),
    row({ shortId: "TASK-5", status: "COMPLETED" }),
    row({ shortId: "TASK-6", status: "COMPLETED", archivedAt: "2026-10-02T00:00:00.000Z" }),
  ];
  const cards = (from: AllTasksRow[], view: "kanban" | "status" = "kanban") =>
    new Map(boardLayout(from, { ...boardScope(view), updated: "all" }, boardNow).columns.map((c) => [c.lane.id, columnCards(c)]));
  const board = cards(rows);
  assert.deepEqual([...board].map(([id, c]) => [id, c.count]), [["needs-you", 0], ["review", 0], ["doing", 1], ["waiting", 0], ["todo", 3], ["done", 1]]);
  assert.deepEqual(board.get("todo")!.offFocus.map((t) => t.shortId).sort(), ["TASK-2", "TASK-3"]);
  assert.deepEqual(board.get("todo")!.footerDrawers, [], "the backlog is listed in the column, not in a drawer too");
  assert.deepEqual(board.get("done")!.footerDrawers.map((d) => d.lane.id), ["archived"]);
  assert.equal(cards(rows.slice(1)).get("todo")!.count, 2, "nothing in focus still counts what is listed");
  assert.equal(cards(rows, "status").get("QUEUED")!.count, 2);
});

test("a bot with only older backlog tasks has zero chips in both views, with older notes in both", () => {
  const rows = ["TASK-1", "TASK-2", "TASK-3"].map((shortId) =>
    row({ shortId, status: "REFINED", agentBotId: "alpha", updatedAt: "2026-09-30T00:00:00.000Z" }));
  const kanban = boardLayout(rows, boardScope("kanban"), boardNow);
  assert.deepEqual([...openTasksByBot(kanban.columns)], []);
  assert.equal(kanban.columns.find((c) => c.lane.id === "todo")?.drawers.find((d) => d.lane.id === "backlog")?.older, 3);
  const status = boardLayout(rows, boardScope("status"), boardNow);
  assert.deepEqual([...openTasksByBot(status.columns)], []);
  assert.equal(status.columns.find((c) => c.lane.id === "REFINED")?.older, 3);
});

test("fleet follows query, priority, time window and hidden lanes without applying selected bot", () => {
  const rows = [
    row({ shortId: "TASK-1", status: "IN_PROGRESS", agentBotId: "alpha", priority: "HIGH", updatedAt: "2026-10-29T00:00:00.000Z", title: "fix board" }),
    row({ shortId: "TASK-2", status: "QUEUED", agentBotId: "alpha", priority: "HIGH", updatedAt: "2025-01-01T00:00:00.000Z", title: "fix board" }),
    row({ shortId: "TASK-3", status: "QUEUED", agentBotId: "alpha", priority: "LOW", updatedAt: "2026-10-29T00:00:00.000Z" }),
    row({ shortId: "TASK-4", status: "REVIEW", agentBotId: "bravo", priority: "HIGH", updatedAt: "2026-10-29T00:00:00.000Z", title: "fix board" }),
  ];
  const scope: BoardScope = { ...boardScope("status"), query: "board", filters: { project: "all", bot: "all", priority: "HIGH" } };
  assert.deepEqual([...openTasksByBot(boardLayout(rows, scope, boardNow).columns)], [["alpha", 1], ["bravo", 1]]);
  assert.deepEqual([...openTasksByBot(boardLayout(rows, scope, boardNow, new Set(["IN_PROGRESS"])).columns)], [["bravo", 1]]);
  assert.deepEqual([...openTasksByBot(boardLayout(rows, { ...scope, updated: "all" }, boardNow).columns)], [["alpha", 2], ["bravo", 1]]);
  assert.deepEqual([...openTasksByBot(boardLayout(rows, { ...scope, filters: { ...scope.filters, bot: "bravo" } }, boardNow).columns)], [["bravo", 1]]);
});

test("every drawer has its hint, and every lane wears its drop status's look", () => {
  for (const view of BOARD_VIEWS) {
    for (const d of BOARD_DRAWERS[view]) assert.ok(DRAWER_HINTS[d.lane.id], d.lane.id);
    for (const l of boardLanes(view)) assert.ok(laneLook(l).color, l.id);
  }
});

test("TASK-1679 archiveAllPrompt names the count and any older tasks it also clears", () => {
  assert.equal(archiveAllPrompt(1, 1), "Archive 1 finished task?");
  assert.equal(archiveAllPrompt(46, 46), "Archive 46 finished tasks?");
  assert.equal(archiveAllPrompt(46, 12), "Archive 46 finished tasks? Includes 34 older than the time filter.");
});

test("TASK-1679 withArchived archives only named finished tasks and undoes exactly the named ones", () => {
  const rows = [
    row({ shortId: "TASK-1", status: "COMPLETED" }),
    row({ shortId: "TASK-2", status: "IN_PROGRESS" }),
    row({ shortId: "TASK-3", status: "FAILED", archivedAt: "2026-01-01T00:00:00.000Z" }),
    row({ shortId: "TASK-4", status: "COMPLETED" }),
  ];
  const at = "2026-10-28T22:00:00.000Z";
  const archived = withArchived(rows, new Set(["TASK-1", "TASK-2", "TASK-3"]), at);
  assert.deepEqual(archived.map((t) => t.archivedAt ?? null), [at, null, "2026-01-01T00:00:00.000Z", null]);
  assert.equal(archived[3], rows[3]);
  const undone = withArchived(archived, new Set(["TASK-1"]), null);
  assert.deepEqual(undone.map((t) => t.archivedAt ?? null), [null, null, "2026-01-01T00:00:00.000Z", null]);
});
