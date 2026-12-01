// TASK-1526 image adds/removes against real PostgreSQL: PATCH imageUrlsAdd /
// imageUrlsRemove edits the list held under the row lock, so an image another
// writer adds meanwhile is kept, not overwritten. Applies the real migrations
// to a fresh database (pgTestDatabase.ts: set TENANT_PG_TEST_URL to a
// THROWAWAY cluster; skipped otherwise).
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import type { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import type { AppEnv } from "./env";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let raw: PgTestDatabase["raw"] | undefined;
let prisma: PrismaClient;
let app: Hono<AppEnv>;
let seq = 0;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1526");
  raw = db.raw;
  process.env.DATABASE_URL = db.url;
  const realBotInfo = await import("./botInfo");
  mock.module("./botInfo", { namedExports: { ...realBotInfo, getBotDefaultModel: async () => null } });
  // The post-commit publish must not reach a live llm-bawt.
  mock.module("./taskWrites/publish", { namedExports: { publishTaskChanged: async () => {} } });
  ({ prisma } = await import("./prisma"));
  const { Hono } = await import("hono");
  const { registerTaskRecordRoutes } = await import("../routes/task-records");
  app = new Hono<AppEnv>();
  registerTaskRecordRoutes(app);
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

async function task(imageUrls: string[] = []) {
  seq += 1;
  const { rows } = await raw!.query<{ id: string }>(
    `INSERT INTO "AgentTask" ("id","shortId","title","status","imageUrls","updatedAt")
     VALUES ($1,$2,$3,'QUEUED',$4,now()) RETURNING "id"`,
    [`t1526-${seq}`, `TASK-${9000 + seq}`, `Fixture ${seq}`, imageUrls],
  );
  return rows[0].id;
}

async function images(id: string) {
  const { rows } = await raw!.query<{ imageUrls: string[] }>(`SELECT "imageUrls" FROM "AgentTask" WHERE "id" = $1`, [id]);
  return rows[0].imageUrls;
}

const patch = (id: string, body: unknown) => app.request(`/api/tasks/tasks/${id}`, {
  method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

/**
 * Start `work` and return once PostgreSQL shows a session waiting on a lock
 * held by `raw`'s open transaction. The write has then reached the row lock
 * before the caller's COMMIT, so anything it read earlier is the stale list.
 * pg_locks/pg_blocking_pids read the live lock table (no per-transaction
 * snapshot). The deadline is only a hang guard, never the coordination.
 */
async function blocked<T>(work: T | Promise<T>, hangGuardMs = 15_000): Promise<{ pending: Promise<T> }> {
  let settled = false;
  const pending = Promise.resolve(work).finally(() => { settled = true; });
  pending.catch(() => {});
  const deadline = Date.now() + hangGuardMs;
  for (;;) {
    const { rows } = await raw!.query(
      `SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid)) LIMIT 1`,
    );
    if (rows.length) break;
    assert.equal(settled, false, "the write finished without waiting on the row lock");
    assert.ok(Date.now() < deadline, "hang guard: the write never waited on the row lock");
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(settled, false, "the write waits for the row lock");
  return { pending };
}

test("an add racing another writer's add waits for the row and keeps both images", { skip }, async () => {
  const t = await task(["/a"]);
  await raw!.query("BEGIN");
  await raw!.query(`UPDATE "AgentTask" SET "imageUrls" = array_append("imageUrls", '/theirs') WHERE "id" = $1`, [t]);
  const { pending } = await blocked(patch(t, { imageUrlsAdd: ["/mine"] }));
  await raw!.query("COMMIT");
  const res = await pending;
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual(await images(t), ["/a", "/theirs", "/mine"]);
  assert.deepEqual(((await res.json()) as { imageUrls: string[] }).imageUrls, ["/a", "/theirs", "/mine"]);
});

test("a remove racing another writer's add drops only the removed image", { skip }, async () => {
  const t = await task(["/a", "/b"]);
  await raw!.query("BEGIN");
  await raw!.query(`UPDATE "AgentTask" SET "imageUrls" = array_append("imageUrls", '/theirs') WHERE "id" = $1`, [t]);
  const { pending } = await blocked(patch(t, { imageUrlsRemove: ["/a"] }));
  await raw!.query("COMMIT");
  assert.equal((await pending).status, 200);
  assert.deepEqual(await images(t), ["/b", "/theirs"]);
});

test("adds already present and removes already gone leave the list as it is", { skip }, async () => {
  const t = await task(["/a"]);
  const res = await patch(t, { imageUrlsAdd: ["/a"], imageUrlsRemove: ["/gone"] });
  assert.equal(res.status, 200);
  assert.deepEqual(await images(t), ["/a"]);
});

test("an edit with a whole-list imageUrls, or a malformed one, is a 400 that writes nothing", { skip }, async () => {
  const t = await task(["/a"]);
  for (const body of [{ imageUrls: [], imageUrlsAdd: ["/b"] }, { imageUrlsAdd: "/b" }, { imageUrlsRemove: [3] }]) {
    assert.equal((await patch(t, { ...body, title: "must not land" })).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(await images(t), ["/a"]);
  const { rows } = await raw!.query<{ title: string }>(`SELECT "title" FROM "AgentTask" WHERE "id" = $1`, [t]);
  assert.notEqual(rows[0].title, "must not land");
});
