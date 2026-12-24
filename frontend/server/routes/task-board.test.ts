import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import type { Hono } from "hono";
import { boardLayout, boardScopeOf } from "@/lib/taskBoard";
import type { AppEnv } from "../lib/env";
import type { FinishedBoardReply } from "../lib/taskBoardView";

// TASK-1460: GET /api/tasks/board lays out the board by the page's own rules.
// The tasks come through the real taskStore.listGridTasks (the grid's read)
// from a stubbed prisma; each case checks the reply against boardLayout run
// on the same tasks as the page receives them from /api/tasks/grid.

const NOW = Date.now();
const HOUR = 60 * 60 * 1000;
const ago = (hours: number) => new Date(NOW - hours * HOUR);
const project = { id: "p1", name: "Product", description: null, color: "#fff", icon: null };

function task(shortId: string, over: Record<string, unknown>) {
  return {
    id: `id-${shortId}`,
    shortId,
    title: `Title ${shortId}`,
    description: `Long description of ${shortId}`,
    status: "QUEUED",
    priority: "MEDIUM",
    agentBotId: null,
    focusRank: null,
    focusedAt: null,
    archivedAt: null,
    blockedReason: null,
    updatedAt: ago(1),
    imageUrls: [],
    project: null,
    steps: [],
    _count: { steps: 0, dependsOn: 0, dependedOnBy: 0, activities: 0, uploads: 0 },
    ...over,
  };
}

const TASKS = [
  task("TASK-1", { focusRank: 1, focusedAt: ago(200), updatedAt: ago(500), agentBotId: "alpha" }),
  task("TASK-2", { focusRank: 2, focusedAt: ago(100), priority: "URGENT", project }),
  task("TASK-3", { priority: "HIGH", agentBotId: "alpha" }),
  task("TASK-4", { updatedAt: ago(24 * 20) }),
  task("TASK-5", { status: "IN_PROGRESS", updatedAt: ago(24 * 40), agentBotId: "bravo", project }),
  task("TASK-6", { status: "BUG", priority: "HIGH", agentBotId: "alpha" }),
  task("TASK-7", { status: "REVIEW", agentBotId: "bravo", title: "Board read for bots" }),
  task("TASK-8", { status: "BLOCKED", blockedReason: "Approve the migration", agentBotId: "bravo" }),
  task("TASK-9", { status: "COMPLETED", updatedAt: ago(3), agentBotId: "alpha" }),
  task("TASK-10", { status: "COMPLETED", updatedAt: ago(24 * 30) }),
  task("TASK-11", { status: "FAILED", updatedAt: ago(5), archivedAt: ago(4) }),
  task("TASK-12", { status: "CANCELLED", updatedAt: ago(2) }),
];

let app: Hono<AppEnv>;

before(async () => {
  mock.module("../lib/prisma", {
    namedExports: {
      prisma: {
        agentTask: {
          findMany: async ({ where }: { where: { status?: { not: string } } }) =>
            TASKS.filter((t) => t.status !== where.status?.not),
        },
      },
    },
  });
  const { Hono } = await import("hono");
  const { taskRoutes } = await import("./tasks");
  app = new Hono<AppEnv>();
  app.route("/", taskRoutes);
});

interface Reply {
  view: string;
  updated: string;
  q: string;
  filters: Record<string, string>;
  rows: string;
  now: string;
  lanes: {
    id: string;
    label: string;
    in?: string;
    windowed: boolean;
    shown: number;
    older: number;
    active: boolean;
    rowsOmitted?: true;
    rows: Record<string, unknown>[];
  }[];
}

async function board(query: string): Promise<Reply> {
  const response = await app.request(`/api/tasks/board${query ? `?${query}` : ""}`);
  assert.equal(response.status, 200, query);
  return (await response.json()) as Reply;
}

/** The board page's layout for the same URL: the grid rows as JSON, laid out with no hidden columns. */
function pageLayout(query: string, nowMs: number) {
  const gridRows = JSON.parse(JSON.stringify(TASKS));
  const params = new URLSearchParams(query);
  const { columns } = boardLayout(gridRows, boardScopeOf((key) => params.get(key)), nowMs);
  return columns.flatMap((c) => [
    { id: c.lane.id, in: undefined as string | undefined, items: c.items, older: c.older },
    ...c.drawers.map((d) => ({ id: d.lane.id, in: c.lane.id, items: d.items, older: d.older })),
  ]).map((l) => ({ id: l.id, in: l.in, shown: l.items.length, older: l.older, rows: l.items.map((t) => t.shortId) }));
}

const laneShape = (reply: Reply) =>
  reply.lanes.map((l) => ({ id: l.id, in: l.in, shown: l.shown, older: l.older, rows: l.rows.map((r) => r.shortId) }));

for (const query of [
  "",
  "updated=all",
  "updated=1h",
  "view=status",
  "view=status&updated=24h",
  "bot=alpha",
  "bot=bravo&view=status&updated=all",
  "project=p1",
  "project=none&priority=HIGH",
  "q=board",
  "view=kanban&updated=all&lane=doing",
  "view=kanban&updated=all&lane=review",
  "view=kanban&updated=all&lane=blocked&bot=missing",
  "view=status&lane=REVIEW",
]) {
  test(`the board's lanes match the page's for "${query || "the default board"}"`, async () => {
    const reply = await board(query);
    assert.deepEqual(laneShape(reply), pageLayout(query, Date.parse(reply.now)));
  });
}

test("the default board: kanban, every column then its shown drawers", async () => {
  const reply = await board("");
  assert.deepEqual([reply.view, reply.updated, reply.q, reply.filters], ["kanban", "7d", "", { project: "all", bot: "all", priority: "all" }]);
  assert.deepEqual(laneShape(reply), [
    { id: "review", in: undefined, shown: 1, older: 0, rows: ["TASK-7"] },
    { id: "doing", in: undefined, shown: 1, older: 0, rows: ["TASK-5"] },
    { id: "waiting", in: undefined, shown: 0, older: 0, rows: [] },
    { id: "blocked", in: undefined, shown: 2, older: 0, rows: ["TASK-6", "TASK-8"] },
    { id: "todo", in: undefined, shown: 2, older: 0, rows: ["TASK-1", "TASK-2"] },
    { id: "backlog", in: "todo", shown: 1, older: 1, rows: ["TASK-3"] },
    { id: "done", in: undefined, shown: 1, older: 1, rows: ["TASK-9"] },
    { id: "archived", in: "done", shown: 1, older: 0, rows: ["TASK-11"] },
  ]);
  assert.deepEqual(reply.lanes.map((l) => [l.label, l.windowed]), [
    ["Review", false], ["Doing", false], ["Waiting", false], ["Blocked & bugs", false], ["To do", false], ["Backlog", true], ["Done", true], ["Archived", true],
  ]);
});

test("only kanban Done defaults to 24 hours; an explicit window still applies", async () => {
  const done = task("TASK-101", { status: "COMPLETED", updatedAt: ago(30) });
  const backlog = task("TASK-102", { updatedAt: ago(30) });
  const active = task("TASK-103", { status: "IN_PROGRESS", updatedAt: ago(30) });
  const archived = task("TASK-104", { status: "COMPLETED", updatedAt: ago(30), archivedAt: ago(29) });
  TASKS.push(done, backlog, active, archived);
  try {
    const kanban = await board("");
    const status = await board("view=status");
    const week = await board("updated=7d");
    const ids = (reply: Reply, lane: string) => reply.lanes.find((l) => l.id === lane)?.rows.map((r) => r.shortId) ?? [];
    assert.ok(!ids(kanban, "done").includes(done.shortId));
    assert.ok(ids(kanban, "backlog").includes(backlog.shortId));
    assert.ok(ids(kanban, "archived").includes(archived.shortId));
    assert.ok(ids(status, "IN_PROGRESS").includes(active.shortId));
    assert.ok(ids(week, "done").includes(done.shortId));
  } finally {
    TASKS.splice(-4);
  }
});

test("rows are compact: the board's fields, no description", async () => {
  const blocked = (await board("")).lanes.find((l) => l.id === "blocked")!.rows.find((r) => r.status === "BLOCKED");
  assert.deepEqual(blocked, {
    id: "id-TASK-8",
    shortId: "TASK-8",
    title: "Title TASK-8",
    status: "BLOCKED",
    priority: "MEDIUM",
    agentBotId: "bravo",
    focusRank: null,
    archivedAt: null,
    updatedAt: ago(1).toISOString(),
    blockedReason: "Approve the migration",
  });
  const archived = (await board("")).lanes.find((l) => l.id === "archived")!.rows[0];
  assert.equal(archived.archivedAt, ago(4).toISOString());
});

test("limit caps each lane's rows and leaves its counts whole", async () => {
  const reply = await board("limit=1");
  const todo = reply.lanes.find((l) => l.id === "todo")!;
  assert.deepEqual([todo.shown, todo.rows.map((r) => r.shortId)], [2, ["TASK-1"]]);
  assert.ok(reply.lanes.every((l) => l.rows.length <= 1));
  // 310 digits parse to Infinity: still not a limit.
  for (const bad of ["0", "-1", "two", "1.5", "9".repeat(310), "9007199254740993"]) {
    const response = await app.request(`/api/tasks/board?limit=${bad}`);
    assert.equal(response.status, 400, bad);
  }
});

// TASK-1555: bots asking "what's going on" read the active lanes' cards only.
test("rows=active keeps every lane and its counts, with cards only in the open columns", async () => {
  const all = await board("");
  const active = await board("rows=active");
  assert.equal(all.rows, "all");
  assert.equal(active.rows, "active");
  assert.deepEqual(
    active.lanes.map((l) => [l.id, l.active, l.shown, l.older, l.rowsOmitted ?? false, l.rows.map((r) => r.shortId)]),
    [
      ["review", true, 1, 0, false, ["TASK-7"]],
      ["doing", true, 1, 0, false, ["TASK-5"]],
      ["waiting", true, 0, 0, false, []],
      ["blocked", true, 2, 0, false, ["TASK-6", "TASK-8"]],
      ["todo", true, 2, 0, false, ["TASK-1", "TASK-2"]],
      ["backlog", false, 1, 1, true, []],
      ["done", false, 1, 1, true, []],
      ["archived", false, 1, 0, true, []],
    ],
  );
  // The full board is the same lanes, flags and counts, with every lane's cards.
  assert.deepEqual(
    all.lanes.map((l) => [l.id, l.active, l.shown, l.older, l.rowsOmitted]),
    active.lanes.map((l) => [l.id, l.active, l.shown, l.older, undefined]),
  );
});

test("rows=active in the status view leaves out the closed statuses' cards", async () => {
  const reply = await board("view=status&updated=all&rows=active");
  const omitted = reply.lanes.filter((l) => l.rowsOmitted).map((l) => l.id);
  assert.deepEqual(omitted.sort(), ["CANCELLED", "COMPLETED", "FAILED"]);
  assert.ok(reply.lanes.filter((l) => !l.rowsOmitted).every((l) => l.active && l.rows.length === l.shown));
});

test("rows=active fits a lookup budget on a board the size of the live one", async () => {
  // The 2026-10-27 board: 182 backlog, 22 done (7d), 182 archived, 13 doing,
  // 9 review, 1 blocked. Its full reply cost a bot ~9k tokens per call.
  const { buildBoardView } = await import("../lib/taskBoardView");
  const many = (n: number, over: Record<string, unknown>, from: number) =>
    Array.from({ length: n }, (_, i) => ({
      ...task(`TASK-${from + i}`, over),
      title: "Bots burn 5-16k tokens per lookup: cheap-lookup rules exist only in one profile",
      focusedAt: null,
    }));
  const live = [
    ...many(1, { status: "BLOCKED", blockedReason: "Approve the restart window for the app and bridges" }, 1),
    ...many(182, { priority: "LOW" }, 100),
    ...many(13, { status: "IN_PROGRESS", agentBotId: "alpha" }, 300),
    ...many(9, { status: "REVIEW", agentBotId: "bravo" }, 400),
    ...many(22, { status: "COMPLETED", updatedAt: ago(30) }, 500),
    ...many(182, { status: "COMPLETED", archivedAt: ago(2) }, 600),
  ];
  const scope = boardScopeOf(() => null);
  const size = (rows: "all" | "active") =>
    JSON.stringify(buildBoardView(live as never, scope, NOW, 20, rows)).length;
  // ~3k tokens at ~4 characters a token.
  assert.ok(size("active") < 12_000, `rows=active board is ${size("active")} chars`);
  assert.ok(size("all") > 2 * size("active"));
});

test("an unknown rows value is an error, never a silent full board", async () => {
  for (const bad of ["", "open", "ALL", "active,all"]) {
    const response = await app.request(`/api/tasks/board?rows=${bad}`);
    assert.equal(response.status, 400, bad);
  }
});

test("every column is in the reply: hidden columns are a browser preference", async () => {
  // The page hides the status view's Cancelled column by default; the endpoint has no such preference.
  const reply = await board("view=status&updated=all");
  assert.ok(reply.lanes.some((l) => l.id === "CANCELLED" && l.rows.some((r) => r.shortId === "TASK-12")));
});

test("unknown view and window values fall back to the board's defaults, as the page does", async () => {
  const reply = await board("view=grid&updated=forever");
  assert.deepEqual([reply.view, reply.updated], ["kanban", "7d"]);
});

test("TASK-2115: waiting= keeps only WAITING tasks of that kind, in Waiting", async () => {
  const waiting = task("TASK-13", {
    status: "WAITING", waitingOn: "RESTART", waitingReason: "claude-code-bridge restart", waitingSince: ago(48),
  });
  TASKS.push(waiting, task("TASK-14", { status: "WAITING", waitingOn: "RELEASE", waitingReason: "prod release", waitingSince: ago(2) }));
  try {
    const parked = (r: Reply) => r.lanes.find((l) => l.id === "waiting")!.rows.map((x) => x.shortId);
    assert.ok(parked(await board("")).includes("TASK-13"));
    assert.deepEqual(parked(await board("waiting=RESTART")), ["TASK-13"]);
    const row = (await board("waiting=RESTART")).lanes.find((l) => l.id === "waiting")!.rows[0];
    assert.equal(row.waitingOn, "RESTART");
    assert.equal(row.waitingSince, ago(48).toISOString());
  } finally {
    TASKS.splice(TASKS.length - 2, 2);
  }
});

// TASK-3929: "what did you all do today" in one read.
const completedAt = (when: Date, to = "COMPLETED") => [{ createdAt: when, meta: { to } }];
const FINISHED = [
  // Finished two days ago and edited an hour ago: not today's work.
  task("TASK-201", { status: "COMPLETED", agentBotId: "alpha", updatedAt: ago(1), activities: completedAt(ago(48)) }),
  task("TASK-202", { status: "COMPLETED", agentBotId: "bravo", updatedAt: ago(1), activities: completedAt(ago(6)) }),
  task("TASK-203", { status: "COMPLETED", agentBotId: "bravo", updatedAt: ago(1), activities: completedAt(ago(4)), archivedAt: ago(1) }),
  task("TASK-204", { status: "FAILED", updatedAt: ago(1), activities: completedAt(ago(2), "FAILED") }),
];

async function finished(query = ""): Promise<{ status: number; body: FinishedBoardReply }> {
  const response = await app.request(`/api/tasks/board?rows=finished${query}`);
  return { status: response.status, body: (await response.json()) as FinishedBoardReply };
}

test("rows=finished: every card finished in 24 hours, by bot, with no open lanes", async () => {
  TASKS.push(...FINISHED);
  try {
    const { body } = await finished();
    assert.deepEqual([body.view, body.updated, body.rows, body.total, body.archived, body.returned, body.next],
      ["kanban", "24h", "finished", 5, 2, 5, undefined]);
    const row = (shortId: string, hours: number, over = {}) =>
      ({ shortId, title: `Title ${shortId}`, finishedAt: ago(hours).toISOString(), ...over });
    assert.deepEqual(body.lanes.map((l) => [l.id, l.label, l.shown, l.rows]), [
      // TASK-9 and TASK-11 have no recorded status change, so their time says it is approximate.
      ["alpha", "alpha", 1, [row("TASK-9", 3, { approximate: true })]],
      ["bravo", "bravo", 2, [row("TASK-203", 4), row("TASK-202", 6)]],
      ["unassigned", "Unassigned", 2, [row("TASK-204", 2, { status: "FAILED" }), row("TASK-11", 5, { status: "FAILED", approximate: true })]],
    ]);
    // Less the archived ones, it is the board's Done column for the same window.
    const done = (await board("updated=24h")).lanes.find((l) => l.id === "done")!;
    assert.equal(body.total - body.archived, done.shown);
    assert.equal((await finished("&bot=bravo")).body.total, 2);
    assert.equal((await finished("&updated=7d")).body.total, 6);
  } finally {
    TASKS.splice(-FINISHED.length);
  }
});

test("rows=finished pages through every card once, on the first page's clock", async () => {
  TASKS.push(...FINISHED);
  try {
    const seen: string[] = [];
    let cursor = "";
    let pages = 0;
    let clock: string | undefined;
    do {
      const { body } = await finished(`&limit=2${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
      clock ??= body.now;
      assert.deepEqual([body.total, body.now], [5, clock]);
      const ids = body.lanes.flatMap((l) => l.rows.map((r) => r.shortId));
      assert.equal(ids.length, body.returned);
      seen.push(...ids);
      cursor = body.next ?? "";
      pages += 1;
    } while (cursor && pages < 10);
    assert.deepEqual([pages, seen], [3, ["TASK-9", "TASK-203", "TASK-202", "TASK-204", "TASK-11"]]);
    // A card finished after the first page was read stays out of the later ones.
    const past = await finished(`&cursor=${ago(5.5).getTime()}:TASK-202`);
    assert.deepEqual([past.body.total, past.body.returned], [1, 0]);
  } finally {
    TASKS.splice(-FINISHED.length);
  }
});

test("a cursor that can't be placed is an error, never a silent restart", async () => {
  assert.equal((await finished("&cursor=2")).status, 400);
  assert.equal((await finished(`&cursor=${NOW}:TASK-1`)).status, 409);
});
