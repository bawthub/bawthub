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
import { setServiceCaller } from "../lib/identity/serviceCaller";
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
    const botId = c.req.header("x-agent-bot-id");
    const forUser = c.req.header("x-agent-for-user");
    if (botId) setServiceCaller(c, { kind: "bot", botId, verified: true, ...(forUser && { forUser }) });
    else setRequestUser(c, { id: "operator", email: null, via: "picker" });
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

async function ask(method: string, path: string, body?: unknown, bot?: string, forUser?: string) {
  const response = await app.request(`/api/tasks/${path}`, {
    method,
    headers: { "content-type": "application/json", ...(bot && { "x-agent-bot-id": bot }), ...(forUser && { "x-agent-for-user": forUser }) },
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

test("a write says what it expects, and the card tells when it entered its status as the board does", { skip }, async () => {
  const { body: { id } } = await ask("POST", "tasks", { title: "Water", agentBotId: "worker", status: "in_progress" });
  assert.equal((await ask("PATCH", `tasks/${id}`, { status: "review", expected: { status: "in_progress", coordinatorBotId: null } })).status, 200);
  const stale = await ask("PATCH", `tasks/${id}`, { title: "Prune", expected: { status: "IN_PROGRESS" } });
  assert.deepEqual([stale.status, stale.body.error], [409, "The task changed: status is REVIEW, not IN_PROGRESS"]);
  assert.equal((await ask("PATCH", `tasks/${id}`, { title: "Prune", expected: { status: "DONE" } })).status, 400);

  const { body: card } = await ask("GET", `tasks/${id}`);
  const { body: board } = await ask("GET", "board");
  const onBoard = (board.lanes as { rows: { id: string; statusSince?: string }[] }[]).flatMap((lane) => lane.rows).find((row) => row.id === id);
  assert.ok(card.statusSince);
  assert.deepEqual([card.title, card.statusSince], ["Water", onBoard?.statusSince]);
});

test("TASK-5026: naming the worker as coordinator is refused with the reason, on a new card and an old one", { skip }, async () => {
  const plain = globalThis.fetch;
  const coordinators = (...slugs: string[]) => {
    globalThis.fetch = (async () => Response.json({ settings: [], bots: slugs.map((slug) => ({ slug, capabilities: ["coordinate"] })) })) as typeof fetch;
  };
  coordinators("worker", "lead");
  try {
    const refused = [409, "worker does the work on this card, so another bot has to coordinate it"];
    const made = await ask("POST", "tasks", { title: "Rake", agentBotId: "worker", coordinatorBotId: "worker" });
    assert.deepEqual([made.status, made.body.error], refused);
    const { rows } = await db!.raw.query(`SELECT 1 FROM "AgentTask" WHERE "title"='Rake'`);
    assert.equal(rows.length, 0);
    const card = await ask("POST", "tasks", { title: "Mow", agentBotId: "worker" });
    const edited = await ask("PATCH", `tasks/${card.body.id}`, { coordinatorBotId: "worker" });
    assert.deepEqual([edited.status, edited.body.error], refused);

    // TASK-4928: with no other bot to name, both work and the card has no coordinator.
    coordinators("worker");
    const alone = await ask("POST", "tasks", { title: "Rake", agentBotId: "worker", coordinatorBotId: "worker" });
    assert.deepEqual([alone.status, alone.body.coordinatorBotId], [201, null]);
    const again = await ask("PATCH", `tasks/${alone.body.id}`, { status: "in_progress", coordinatorBotId: "worker" });
    assert.deepEqual([again.status, again.body.coordinatorBotId], [200, null]);
  } finally {
    globalThis.fetch = plain;
  }
});

test("attaching a design spec approves that version in the Playground, once its card stops asking", { skip }, async () => {
  const pg = "pg_01JABCDEFGHJKMNPQRSTVWXYZ0";
  const approvals: string[] = [];
  let status = 200;
  const plain = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!String(url).includes("/approve")) return plain(url, init);
    approvals.push(`${init?.method} ${String(url).replace("http://llm", "")} ${init?.body}`);
    return Response.json({}, { status });
  }) as typeof fetch;
  const approval = (revision: number) => `POST /v1/playground/${pg}/approve?user=operator {"revision":${revision},"approved_by":"user"}`;
  const taken = () => approvals.splice(0);
  try {
    const card = await ask("POST", "tasks", { title: "Build it" });
    const at = `tasks/${card.body.id}`;
    await ask("PATCH", at, { specArtifactsAdd: [{ id: pg, revision: 2 }] });
    assert.deepEqual(taken(), [approval(2)]);
    await ask("PATCH", at, { title: "Build it now" });
    assert.deepEqual(taken(), [], "an unrelated edit");

    const checkLinks = [{ label: "Mockup", path: `/media/playground?open=${pg}`, steps: ["Pick one"] }];
    const asked = await ask("PATCH", at, { status: "NEEDS_USER", agentBotId: "helper", checkLinks, specArtifactsAdd: [{ id: pg, revision: 3 }] });
    assert.equal(asked.status, 200);
    assert.deepEqual(taken(), [], "still a question");
    await ask("PATCH", at, { status: "IN_PROGRESS" });
    assert.deepEqual(taken(), [approval(3)]);

    // A backend restart: tried again by itself, and by attaching the same version again.
    const { approvalRetryMs } = await import("../lib/playgroundTasks");
    approvalRetryMs.splice(0, approvalRetryMs.length, 20);
    status = 503;
    const again = { specArtifactsAdd: [{ id: pg, revision: 3 }] };
    assert.equal((await ask("PATCH", at, again)).status, 200);
    status = 200;
    for (let i = 0; i < 100 && approvals.length < 2; i++) await new Promise((done) => setTimeout(done, 20));
    assert.deepEqual(taken(), [approval(3), approval(3)]);
    await ask("PATCH", at, again);
    assert.deepEqual(taken(), [approval(3)]);

    status = 404;
    const other = await ask("POST", "tasks", { title: "Another", specArtifacts: [{ id: pg, revision: 3 }] });
    assert.equal(other.status, 201, "the card is saved whatever the Playground says");
    assert.deepEqual(taken(), [approval(3)]);
  } finally {
    globalThis.fetch = plain;
  }
});

test("TASK-4689: a card a bot hands over belongs to the person whose turn it is in", { skip }, async () => {
  const markedFor = async (id: unknown) => (await db!.raw.query<{ user: string | null }>(
    `SELECT "meta"->>'userId' AS "user" FROM "AgentActivity" WHERE "taskId"=$1 AND "type"='task.handoff_pending' ORDER BY "createdAt"`, [id]))
    .rows.map((row) => row.user);
  const sams = await ask("POST", "tasks", { title: "Sam's", agentBotId: "worker" }, "helper", "sam");
  const alexs = await ask("POST", "tasks", { title: "Alex's" }, "helper", "alex");
  await ask("PATCH", `tasks/${alexs.body.id}`, { agentBotId: "worker" }, "helper", "alex");
  const nobodys = await ask("POST", "tasks", { title: "From a schedule", agentBotId: "worker" }, "helper");
  assert.deepEqual(
    [await markedFor(sams.body.id), await markedFor(alexs.body.id), await markedFor(nobodys.body.id)],
    [["sam"], ["alex"], [null]]);
});

test("TASK-4591: a bot that starts a card nobody owns becomes its owner, with nothing sent to it", { skip }, async () => {
  const markers = async (id: unknown) => (await db!.raw.query<{ type: string }>(
    `SELECT "type" FROM "AgentActivity" WHERE "taskId"=$1 AND ("type" LIKE 'task.hand%' OR "type"='task.dispatch_delivery')`, [id])).rows;
  const created = await ask("POST", "tasks", { title: "First job", status: "IN_PROGRESS" }, "helper");
  assert.deepEqual([created.status, created.body.agentBotId, created.body.handoff], [201, "helper", undefined]);
  assert.deepEqual(await markers(created.body.id), []);

  const filed = await ask("POST", "tasks", { title: "Filed" }, "helper");
  assert.equal(filed.body.agentBotId, null);
  const started = await ask("PATCH", `tasks/${filed.body.id}`, { status: "IN_PROGRESS" }, "helper");
  assert.deepEqual([started.status, started.body.agentBotId, started.body.handoff], [200, "helper", undefined]);
  assert.deepEqual(await markers(filed.body.id), []);
  const later = await ask("PATCH", `tasks/${filed.body.id}`, { status: "IN_PROGRESS" }, "other");
  assert.equal(later.body.agentBotId, "helper", "an owned card keeps its owner");

  // Two bots start one card at the same moment: the first to take the row keeps it.
  const shared = await ask("POST", "tasks", { title: "Contested" });
  const claims = await Promise.all(["one", "two"].map((bot) => ask("PATCH", `tasks/${shared.body.id}`, { status: "IN_PROGRESS" }, bot)));
  assert.deepEqual(claims.map((r) => r.status), [200, 200]);
  const assigned = await db!.raw.query(`SELECT 1 FROM "AgentActivity" WHERE "taskId"=$1 AND "type"='task.assigned'`, [shared.body.id]);
  assert.equal(assigned.rows.length, 1);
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
