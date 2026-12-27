// The task and project routes as the app runs them, against real PostgreSQL:
// what a request stores, and what a wrong one is told (task-records.test.ts
// fakes the write layer). pgTestDatabase.ts: TENANT_PG_TEST_URL must be a
// THROWAWAY cluster.
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { errorReply } from "../lib/errorReply";
import { setRequestUser } from "../lib/identity/requestUser";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../lib/pgTestDatabase";

let db: PgTestDatabase | undefined;
let app: Hono<AppEnv>;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t3989");
  process.env.DATABASE_URL = db.url;
  process.env.BAWTHUB_LLM_URL = "http://llm";
  globalThis.fetch = (async () => Response.json({ settings: [], bots: [] })) as typeof fetch;
  mock.module("../lib/taskWrites/publish", { namedExports: { publishTaskChanged: async () => {}, publishProjectChanged: async () => {} } });
  const { taskRoutes } = await import("./tasks");
  app = new Hono<AppEnv>();
  app.onError(errorReply);
  app.use("*", async (c, next) => {
    setRequestUser(c, { id: "operator", email: null, via: "picker" });
    await next();
  });
  app.route("/", taskRoutes);
});

after(async () => {
  if (skip) return;
  const { prisma } = await import("../lib/prisma");
  await prisma.$disconnect();
  await db?.close();
});

async function ask(method: string, path: string, body?: unknown) {
  const response = await app.request(`/api/tasks/${path}`, {
    method, headers: { "content-type": "application/json" },
    ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

test("a card is created, edited, moved and deleted as the board does it", { skip }, async () => {
  const project = await ask("POST", "projects", { name: "Garden" });
  assert.equal(project.status, 201);
  const first = await ask("POST", "tasks", { title: "Dig", projectId: project.body.id, imageUrls: ["/a.png"], steps: [{ title: "Find a spade" }] });
  assert.equal(first.status, 201);
  const second = await ask("POST", "tasks", { title: "Plant", projectId: project.body.id, priority: "high" });
  assert.deepEqual([first.body.position, second.body.position], [0, 1]);
  assert.equal(second.body.priority, "HIGH");
  assert.match(String(second.body.shortId), /^TASK-\d+$/);

  const edited = await ask("PATCH", `tasks/${second.body.shortId}`, { status: "in_progress", outcome: "Beans", position: 0 });
  assert.equal(edited.status, 200);
  const rows = await db!.raw.query(`SELECT "title","status","position","outcome","imageUrls" FROM "AgentTask" ORDER BY "position"`);
  assert.deepEqual(rows.rows, [
    { title: "Plant", status: "IN_PROGRESS", position: 0, outcome: "Beans", imageUrls: [] },
    { title: "Dig", status: "QUEUED", position: 1, outcome: null, imageUrls: ["/a.png"] },
  ]);

  assert.equal((await ask("PATCH", `tasks/${first.body.id}`, { projectId: "" })).status, 200);
  assert.equal((await ask("DELETE", `tasks/${first.body.id}`)).status, 200);
  const gone = await ask("GET", `tasks/${first.body.id}`);
  assert.deepEqual([gone.body.status, gone.body.projectId], ["DELETED", null]);
});

test("a wrong request says what is wrong and changes nothing", { skip }, async () => {
  const card = await ask("POST", "tasks", { title: "Fixture", imageUrls: ["/a.png"] });
  const at = `tasks/${card.body.id}`;
  for (const [method, path, body, status, error] of [
    ["PATCH", at, { imageUrls: "/b.png" }, 400, /^imageUrls must be an array/],
    ["PATCH", at, { priority: "SOON" }, 400, /^priority must be one of/],
    ["PATCH", at, { projectId: "nope" }, 400, /^No project has the id nope$/],
    ["POST", "tasks", { title: "x", projectId: "nope" }, 400, /^No project has the id nope$/],
    ["PATCH", at, "{oops", 400, /not valid JSON/],
    ["PATCH", "tasks/TASK-99999", { title: "x" }, 404, /^Task not found$/],
    ["PATCH", "projects/nope", { name: "x" }, 404, /^Not found$/],
    ["POST", "projects", { name: "Garden" }, 409, /^Another record already has that name$/],
  ] as const) {
    const reply = await ask(method, path, body);
    assert.equal(reply.status, status, `${method} ${path} ${JSON.stringify(body)}: ${JSON.stringify(reply.body)}`);
    assert.match(String(reply.body.error), error);
  }
  const { rows } = await db!.raw.query(`SELECT "title","priority","imageUrls" FROM "AgentTask" WHERE "id"=$1`, [card.body.id]);
  assert.deepEqual(rows, [{ title: "Fixture", priority: "MEDIUM", imageUrls: ["/a.png"] }]);
});

test("a server fault is a 500 in words, without the database's own text", { skip }, async () => {
  await db!.raw.query(`ALTER TABLE "AgentProject" RENAME TO "AgentProjectAway"`);
  const reply = await ask("GET", "projects");
  await db!.raw.query(`ALTER TABLE "AgentProjectAway" RENAME TO "AgentProject"`);
  assert.equal(reply.status, 500);
  assert.deepEqual(reply.body, { error: "Something went wrong on the server; its log says what" });
});
