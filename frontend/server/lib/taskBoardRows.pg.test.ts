// TASK-4359 against real PostgreSQL: the folded read gives the same board
// replies as laying out every card. Applies the real migrations to a fresh
// database (pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY cluster;
// skipped otherwise).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { TASK_STATUSES } from "@/lib/taskStatuses";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";
import { boardQueryOf, buildBoardView, buildFinishedView } from "./taskBoardView";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let readBoardRows: typeof import("./taskBoardRows")["readBoardRows"];
let readGridRows: typeof import("./taskGridRows")["readGridRows"];

const NOW = Date.parse("2026-06-15T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const ago = (hours: number) => new Date(NOW - hours * HOUR);
/** Both sides of every window, and exactly on the 24 hour and 7 day edges. */
const AGES = [0.5, 5, 24, 30, 24 * 7, 24 * 7 + 0.001, 24 * 20, 24 * 90];

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t4359", { timezone: "America/New_York" });
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("./prisma"));
  ({ readBoardRows } = await import("./taskBoardRows"));
  ({ readGridRows } = await import("./taskGridRows"));

  for (const id of ["p1", "p2"]) {
    await prisma.agentProject.create({ data: { id, name: `Project ${id}`, description: "d", contextPrompt: "c" } });
  }
  let n = 0;
  const tasks: Record<string, unknown>[] = [];
  const activity: Record<string, unknown>[] = [];
  for (const status of TASK_STATUSES) {
    for (const [i, age] of AGES.entries()) {
      for (const archived of [false, true]) {
        for (const clock of ["none", "same", "earlier", "later"]) {
          n += 1;
          const id = `t${String(n).padStart(4, "0")}`;
          tasks.push({
            id, shortId: `TASK-${n}`, title: n % 5 === 0 ? `Fix the ÉCRAN ${n}` : `Card ${n}`, status,
            priority: ["URGENT", "MEDIUM", "LOW"][n % 3],
            agentBotId: [null, "alpha", "bravo"][(n + i) % 3], labels: [[], ["phone"], ["bot idea", "phone", "all"]][n % 3], projectId: [null, "p1", "p2"][(n >> 2) % 3],
            // Milliseconds apart, so the order never rests on a tie; one card sits exactly on each edge.
            updatedAt: new Date(ago(age).getTime() - (status === "COMPLETED" && !archived && clock === "none" ? 0 : n)),
            archivedAt: archived ? ago(age) : null,
            ...(status === "QUEUED" && n % 2 && { focusRank: n, focusedAt: ago(age) }),
            ...(status === "WAITING" && { waitingOn: n % 2 ? "RESTART" : "RELEASE", waitingReason: "r", waitingSince: ago(age) }),
            ...(status === "BLOCKED" && { blockedReason: "why" }),
          });
          if (clock !== "none") {
            const shift = { same: 0, earlier: 40, later: -10 }[clock]!;
            activity.push({ type: "task.status_changed", taskId: id, actorType: "user", actorId: "operator",
              createdAt: new Date(ago(age + shift).getTime() - n), meta: { to: status } });
          }
        }
      }
    }
  }
  await prisma.agentTask.createMany({ data: tasks as never });
  await prisma.agentActivity.createMany({ data: activity as never });
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

const parse = (query: string) => {
  const params = new URLSearchParams(query);
  const parsed = boardQueryOf((key) => params.get(key) ?? undefined);
  assert.ok(!("error" in parsed), query);
  return parsed;
};

test("every board reply is the one laying out every card gives", { skip }, async () => {
  const every = await readGridRows(prisma);
  const filters = ["", "bot=alpha", "project=p1", "project=none", "priority=LOW", "bot=bravo&project=p2&priority=URGENT",
    "waiting=RESTART", "lane=done", "q=card", "q=TASK-12", "q=alpha+project", "q=%22Project+p2%22", "q=%C3%A9cran", "q=100%25_", "q=%00", "q=nothing-has-this",
    "label=phone", "label=all", "label=Bot+Idea", "q=label%3A%22bot+idea%22", "q=label%3Aphone+card", "q=idea"];
  let compared = 0;
  for (const view of ["kanban", "status"]) {
    for (const updated of ["", "1h", "24h", "48h", "7d", "30d", "all"]) {
      for (const rows of ["all", "active", "finished"]) {
        for (const filter of filters) {
          const query = `view=${view}&rows=${rows}&limit=5${updated && `&updated=${updated}`}${filter && `&${filter}`}`;
          const { scope, limit } = parse(query);
          const cards = await readBoardRows(prisma, scope, NOW, rows as "all");
          const reply = (source: typeof cards) => rows === "finished"
            ? buildFinishedView(source, scope, NOW, limit)
            : buildBoardView(source, scope, NOW, limit, rows as "all");
          assert.deepEqual(reply(cards), reply(every), query);
          compared += 1;
        }
      }
    }
  }
  assert.equal(compared, 2 * 7 * 3 * filters.length);
});

test("finished cards the reply can't list are folded, and none are lost", { skip }, async () => {
  const total = (await readGridRows(prisma)).length;
  const finished = (rows: { status: string }[]) => rows.filter((r) => ["COMPLETED", "FAILED", "CANCELLED"].includes(r.status));
  const read = async (query: string) => {
    const { scope, rows } = parse(query);
    const cards = await readBoardRows(prisma, scope, NOW, rows);
    assert.equal(cards.reduce((n, r) => n + r.count!, 0), total, query);
    return cards;
  };
  const day = await read("rows=active&updated=24h");
  assert.ok(day.some((r) => r.count! > 1));
  assert.ok(day.every((r) => r.count === 1 || finished([r]).length === 1));
  // rows=active never lists a finished card, whatever the window, so a few rows stand for all 192.
  for (const query of ["rows=active", "rows=active&updated=24h", "rows=active&updated=all"]) {
    assert.ok(finished(await read(query)).length <= 48, query);
  }
  // This one lists them, so each comes back.
  assert.equal((await read("rows=all&updated=all")).length, total);
});
