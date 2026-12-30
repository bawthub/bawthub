// TASK-3987 against real PostgreSQL: the board's one-statement grid read, the
// rows a task write streams, and position writes that touch only the cards
// that move. Applies the real migrations to a fresh database
// (pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped
// otherwise).
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";
import type { TaskChange } from "./taskWrites/taskChange";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let readGridRows: typeof import("./taskGridRows")["readGridRows"];
let readGridJson: typeof import("./taskGridRows")["readGridJson"];
let taskChange: typeof import("./taskWrites/taskChange");
let handler: typeof import("./taskWrites/handler");
const published: Array<{ ids: string[]; change: TaskChange | null }> = [];
const USER = { actorType: "user" as const, actorId: "operator" };
const OLD = new Date("2026-01-02T03:04:05.678Z");

before(async () => {
  if (skip) return;
  // A session zone other than UTC: raw timestamps must still read as Prisma's do.
  db = await createPgTestDatabase("t3987", { timezone: "America/New_York" });
  process.env.DATABASE_URL = db.url;
  mock.module("./taskWrites/publish", { namedExports: {
    publishTaskChanged: async (ids: ReadonlySet<string>, change: TaskChange | null) => { published.push({ ids: [...ids].sort(), change }); },
    publishProjectChanged: async () => {},
  } });
  ({ prisma } = await import("./prisma"));
  ({ readGridRows, readGridJson } = await import("./taskGridRows"));
  taskChange = await import("./taskWrites/taskChange");
  handler = await import("./taskWrites/handler");
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

beforeEach(async () => {
  if (skip) return;
  published.length = 0;
  await prisma.agentActivity.deleteMany();
  await prisma.agentTask.deleteMany();
  await prisma.agentProject.deleteMany();
});

let seq = 0;
const task = (id: string, data: Record<string, unknown> = {}) => prisma.agentTask.create({
  data: { id, shortId: `TASK-${8000 + (seq += 1)}`, title: id, updatedAt: OLD, ...data } as never,
});
const project = (id: string) => prisma.agentProject.create({ data: { id, name: id, description: "long", contextPrompt: "long" } });

test("a row has short text, the counts, its project and the time it entered its status", { skip }, async () => {
  const p = await project("p1");
  await task("dep");
  const link = { label: "Open", path: "/x", steps: ["look"] };
  const full = await task("a", {
    projectId: "p1", status: "NEEDS_USER", description: `${"x".repeat(150)}${" ".repeat(20)}tail`, response: "short",
    imageUrls: ["/a.png", "/b.png"], checkLinks: [link], archivedAt: OLD,
    dependsOn: { connect: { id: "dep" } },
    steps: { create: [{ title: "1", orderIndex: 0, status: "COMPLETED" }, { title: "2", orderIndex: 1 }] },
  });
  const changed = (to: string, createdAt: Date) => prisma.agentActivity.create({
    data: { type: "task.status_changed", taskId: "a", actorType: "user", actorId: "operator", createdAt, meta: { to } } as never });
  await changed("IN_PROGRESS", new Date("2026-01-01T00:00:00Z"));
  await changed("NEEDS_USER", OLD);

  const [row] = await readGridRows(prisma, { ids: ["a"] });
  assert.equal(row.description, `${"x".repeat(150)}…`);
  assert.equal(row.response, "short");
  assert.deepEqual([row.stepsTotal, row.stepsDone, row.dependsOnIds.length, row.dependedOnByCount, row.activitiesCount, row.uploadsCount, row.imageCount],
    [2, 1, 1, 0, 2, 0, 2]);
  assert.deepEqual(row.project, { id: "p1", name: "p1", color: p.color, icon: p.icon, agentBotId: null, createdAt: p.createdAt, updatedAt: p.updatedAt });
  assert.deepEqual(row.checkLinks, [link]);
  assert.deepEqual([row.createdAt, row.updatedAt, row.archivedAt, row.statusSince], [full.createdAt, full.updatedAt, OLD, OLD]);

  // The last recorded change leads elsewhere, so it doesn't date this status.
  await changed("BLOCKED", new Date("2026-02-01T00:00:00Z"));
  assert.equal((await readGridRows(prisma, { ids: ["a"] }))[0].statusSince, null);
  const [dep] = await readGridRows(prisma, { ids: ["dep"] });
  assert.deepEqual([dep.dependedOnByCount, dep.project, dep.checkLinks], [1, null, []]);
});

test("every task but the deleted, newest update first", { skip }, async () => {
  await task("old");
  await task("new", { updatedAt: new Date("2026-03-01T00:00:00Z") });
  await task("gone", { status: "DELETED" });
  assert.deepEqual((await readGridRows(prisma)).map((r) => r.id), ["new", "old"]);
  assert.deepEqual((await readGridRows(prisma, { ids: ["gone"], includeDeleted: true })).map((r) => r.id), ["gone"]);
  assert.deepEqual(await readGridRows(prisma, { ids: [] }), []);
});

test("the page's JSON is the same rows, written by the database", { skip }, async () => {
  const same = async (includeDeleted: boolean) => {
    const rows = await readGridRows(prisma, { includeDeleted });
    const { tasks, total } = await readGridJson(prisma, { includeDeleted });
    assert.deepEqual(JSON.parse(tasks), JSON.parse(JSON.stringify(rows)));
    assert.equal(total, rows.length);
    return total;
  };
  assert.equal(await same(false), 0);
  await project("p1");
  await task("plain", { updatedAt: new Date("2026-03-01T00:00:00Z") });
  await task("full", {
    projectId: "p1", status: "NEEDS_USER", title: 'Say "hi" \\ é 🎙\n\u2028', description: "x".repeat(400), response: "tab\there", outcome: "o",
    checkLinks: [{ label: "Open", path: "/x", steps: ["look"] }], imageUrls: ["/a.png"], agentBotId: "alpha", focusRank: 2,
    focusedAt: new Date("2026-02-01T00:00:00.007Z"), archivedAt: OLD, dependsOn: { connect: { id: "plain" } },
    steps: { create: [{ title: "1", orderIndex: 0, status: "COMPLETED" }] },
  });
  await task("parked", { status: "WAITING", waitingOn: "RESTART", waitingReason: "r", waitingSince: OLD, updatedAt: new Date("2026-04-01T00:00:00Z") });
  await prisma.agentActivity.create({ data: { type: "task.status_changed", taskId: "full", actorType: "user", actorId: "operator", createdAt: OLD, meta: { to: "NEEDS_USER" } } as never });
  await task("gone", { status: "DELETED", updatedAt: new Date("2026-05-01T00:00:00Z") });
  assert.deepEqual([await same(false), await same(true)], [3, 4]);
});

test("a write streams the rows it changed, the deleted ones by id only", { skip }, async () => {
  await task("a");
  await task("b");
  const start = await taskChange.readClock();
  await handler.TaskUpdateHandler.run(USER, async (ctx) => {
    await ctx.patchTask({ taskId: "a", fields: { title: "renamed" } });
    await ctx.softDeleteTask("b");
  });
  const [{ ids, change }] = published;
  assert.deepEqual(ids, ["a", "b"]);
  assert.deepEqual(change?.rows?.map((r) => [r.id, r.title]), [["a", "renamed"]]);
  assert.ok(change!.at > start, "stamped by the database clock, after the write");
  const many = new Set(Array.from({ length: taskChange.TASK_CHANGED_MAX_ROWS + 1 }, (_, i) => `t${i}`));
  assert.equal((await taskChange.readTaskChange(many))?.rows, null, "a large set names its tasks only");
});

test("moving a card writes only the cards that shift and leaves their updatedAt alone", { skip }, async () => {
  await project("p1");
  await project("p2");
  for (const [i, id] of ["a", "b", "c", "d"].entries()) await task(id, { projectId: "p1", position: i });
  await task("z", { projectId: "p2", position: 0 });
  const positions = async (projectId: string) =>
    (await prisma.agentTask.findMany({ where: { projectId }, orderBy: { position: "asc" } })).map((t) => `${t.id}${t.position}`);
  const edited = async () => (await prisma.agentTask.findMany({ where: { updatedAt: { not: OLD } }, orderBy: { id: "asc" } })).map((t) => t.id);

  await handler.TaskUpdateHandler.run(USER, (ctx) => ctx.reorderTasks(["a", "c", "b", "d"]));
  assert.deepEqual(await positions("p1"), ["a0", "c1", "b2", "d3"]);
  assert.deepEqual(published.at(-1)?.ids, ["b", "c"]);
  assert.deepEqual(await edited(), []);

  await handler.TaskUpdateHandler.run(USER, (ctx) => ctx.patchTask({ taskId: "c", fields: { projectId: "p2" } }));
  assert.deepEqual([await positions("p1"), await positions("p2")], [["a0", "b1", "d2"], ["z0", "c1"]]);
  assert.deepEqual(await edited(), ["c"]);
  assert.deepEqual(published.at(-1)?.ids, ["b", "c", "d"]);
});
