// TASK-1592: GET /api/tasks/tasks?q=…&sort=relevance against real
// PostgreSQL. Spotlight's "Best matches" used to mean "newest": an older task
// with the query in its title sat under every newer task that only mentioned
// it in the description. Applies the real migrations to a fresh database
// (pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped
// otherwise).
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import type { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import type { AppEnv } from "./env";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let app: Hono<AppEnv>;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1592");
  process.env.DATABASE_URL = db.url;
  const realBotInfo = await import("./botInfo");
  mock.module("./botInfo", { namedExports: { ...realBotInfo, getBotDefaultModel: async () => null } });
  mock.module("./taskWrites/publish", { namedExports: { publishTaskChanged: async () => {} } });
  ({ prisma } = await import("./prisma"));
  const { Hono } = await import("hono");
  const { registerTaskRecordRoutes } = await import("../routes/task-records");
  app = new Hono<AppEnv>();
  registerTaskRecordRoutes(app);

  // One archived, older title match; newer tasks that only mention "board" in
  // their description or outcome; one newer title substring; one non-match.
  const rows: Array<[string, string, string, string | null, string, string | null]> = [
    ["t-title", "TASK-1540", "board enhancements", null, "2026-10-01T00:00:00Z", "2026-10-02T00:00:00Z"],
    ["t-desc1", "TASK-1584", "Context recall", "Shows on the board", "2026-10-26T00:00:00Z", null],
    ["t-desc2", "TASK-1585", "Turn logs panel", "board column tweaks", "2026-10-27T00:00:00Z", null],
    ["t-outc", "TASK-1586", "Usage cards", null, "2026-10-27T06:00:00Z", null],
    ["t-sub", "TASK-1587", "Dashboard polish", null, "2026-10-25T00:00:00Z", null],
    ["t-none", "TASK-1588", "Unrelated", "nothing here", "2026-10-27T12:00:00Z", null],
  ];
  for (const [id, shortId, title, description, updatedAt, archivedAt] of rows) {
    await db.raw.query(
      `INSERT INTO "AgentTask" ("id","shortId","title","description","outcome","status","updatedAt","archivedAt")
       VALUES ($1,$2,$3,$4,$5,'COMPLETED'::"TaskStatus",$6,$7)`,
      [id, shortId, title, description, id === "t-outc" ? "Moved off the board" : null, updatedAt, archivedAt],
    );
  }
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

async function list(query: string) {
  const response = await app.request(`/api/tasks/tasks${query}`);
  assert.equal(response.status, 200);
  const body = await response.json() as { tasks: Array<{ id: string; steps?: unknown }>; total: number };
  return { ids: body.tasks.map((t) => t.id), total: body.total, tasks: body.tasks };
}

test("relevance ranks the older title match first; description-only matches follow newest first", { skip }, async () => {
  const { ids, total, tasks } = await list("?q=board&sort=relevance");
  assert.deepEqual(ids, ["t-title", "t-sub", "t-outc", "t-desc2", "t-desc1"]);
  assert.equal(total, 5);
  assert.ok(Array.isArray(tasks[0].steps), "rows keep the full task shape");
});

test("relevance pages over the ranked order with the same total", { skip }, async () => {
  assert.deepEqual((await list("?q=board&sort=relevance&limit=2")).ids, ["t-title", "t-sub"]);
  const page = await list("?q=board&sort=relevance&limit=2&offset=2");
  assert.deepEqual(page.ids, ["t-outc", "t-desc2"]);
  assert.equal(page.total, 5);
});

test("relevance keeps the route's other filters", { skip }, async () => {
  assert.deepEqual((await list("?q=board&sort=relevance&archived=false")).ids, ["t-sub", "t-outc", "t-desc2", "t-desc1"]);
});

test("an exact shortId wins over title matches", { skip }, async () => {
  assert.deepEqual((await list("?q=1587&sort=relevance")).ids, ["t-sub"]);
  assert.equal((await list("?q=TASK-1540&sort=relevance")).ids[0], "t-title");
});

test("sort=updated is unchanged: newest first", { skip }, async () => {
  assert.deepEqual((await list("?q=board&sort=updated")).ids, ["t-outc", "t-desc2", "t-desc1", "t-sub", "t-title"]);
});

test("sort=relevance without q falls back to the default newest-first order", { skip }, async () => {
  assert.deepEqual((await list("?sort=relevance")).ids,
    ["t-none", "t-outc", "t-desc2", "t-desc1", "t-sub", "t-title"]);
});
