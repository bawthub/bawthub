// TASK-2494 image roles/captions against real PostgreSQL: imageLabelsSet and
// replaceResults are applied to the labels held under the row lock, follow
// the final image list, and are audited as a count. Applies the real
// migrations to a fresh database (pgTestDatabase.ts: set TENANT_PG_TEST_URL to
// a THROWAWAY cluster; skipped otherwise).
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
  db = await createPgTestDatabase("t2494");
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

async function task(imageUrls: string[] = [], imageLabels: unknown = {}) {
  seq += 1;
  const { rows } = await raw!.query<{ id: string }>(
    `INSERT INTO "AgentTask" ("id","shortId","title","status","imageUrls","imageLabels","updatedAt")
     VALUES ($1,$2,$3,'QUEUED',$4,$5,now()) RETURNING "id"`,
    [`t2494-${seq}`, `TASK-${9500 + seq}`, `Fixture ${seq}`, imageUrls, JSON.stringify(imageLabels)],
  );
  return rows[0].id;
}

async function stored(id: string) {
  const { rows } = await raw!.query<{ imageUrls: string[]; imageLabels: unknown }>(
    `SELECT "imageUrls", "imageLabels" FROM "AgentTask" WHERE "id" = $1`, [id]);
  return rows[0];
}

const patch = (id: string, body: unknown) => app.request(`/api/tasks/tasks/${id}`, {
  method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

test("legacy rows read as no labels; an add can label its own new image", { skip }, async () => {
  const t = await task(["/old"]);
  assert.deepEqual((await stored(t)).imageLabels, {});
  const res = await patch(t, { imageUrlsAdd: ["/phone"], imageLabelsSet: { "/phone": { role: "result", caption: "Phone, preview" } } });
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual((await stored(t)).imageLabels, { "/phone": { role: "result", caption: "Phone, preview" } });
  assert.deepEqual(((await res.json()) as { imageLabels: unknown }).imageLabels, { "/phone": { role: "result", caption: "Phone, preview" } });
});

test("a separate result add keeps its sibling current; replaceResults retires the old set only", { skip }, async () => {
  const t = await task(["/req", "/phone"], { "/req": { role: "requirement" }, "/phone": { role: "result" } });
  assert.equal((await patch(t, { imageUrlsAdd: ["/desktop"], imageLabelsSet: { "/desktop": { role: "result" } } })).status, 200);
  assert.deepEqual((await stored(t)).imageLabels, { "/req": { role: "requirement" }, "/phone": { role: "result" }, "/desktop": { role: "result" } });
  const res = await patch(t, { imageUrlsAdd: ["/phone2"], imageLabelsSet: { "/phone2": { role: "result" } }, replaceResults: true });
  assert.equal(res.status, 200);
  const after = await stored(t);
  assert.deepEqual(after.imageUrls, ["/req", "/phone", "/desktop", "/phone2"], "nothing is unlinked");
  assert.deepEqual(after.imageLabels, {
    "/req": { role: "requirement" }, "/phone": { role: "history" }, "/desktop": { role: "history" }, "/phone2": { role: "result" },
  });
});

test("removing an image drops its label; labelling an image not on the task is a 409 that writes nothing", { skip }, async () => {
  const t = await task(["/a", "/b"], { "/a": { role: "requirement" }, "/b": { role: "result" } });
  assert.equal((await patch(t, { imageUrlsRemove: ["/b"] })).status, 200);
  assert.deepEqual((await stored(t)).imageLabels, { "/a": { role: "requirement" } });
  const res = await patch(t, { imageLabelsSet: { "/nope": { role: "result" } }, title: "must not land" });
  assert.equal(res.status, 409);
  const { rows } = await raw!.query<{ title: string }>(`SELECT "title" FROM "AgentTask" WHERE "id" = $1`, [t]);
  assert.notEqual(rows[0].title, "must not land");
});

test("malformed labels are a 400; a relabel is audited as a count", { skip }, async () => {
  const t = await task(["/a"]);
  for (const body of [{ imageLabelsSet: { "/a": { role: "final" } } }, { imageLabelsSet: ["/a"] }, { replaceResults: "yes" }]) {
    assert.equal((await patch(t, body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await patch(t, { imageLabelsSet: { "/a": { role: "requirement" } } })).status, 200);
  const { rows } = await raw!.query<{ meta: { changes: unknown[] } }>(
    `SELECT "meta" FROM "AgentActivity" WHERE "taskId" = $1 AND "type" = 'task.updated' ORDER BY "createdAt" DESC LIMIT 1`, [t]);
  assert.deepEqual(rows[0].meta.changes, [{ field: "imageLabels", changed: 1 }]);
});

test("a task can be created with labelled images", { skip }, async () => {
  const res = await app.request("/api/tasks/tasks", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "With refs", imageUrls: ["/ref"], imageLabelsSet: { "/ref": { role: "requirement" } } }),
  });
  assert.ok(res.status === 200 || res.status === 201, await res.clone().text());
  const { id } = (await res.json()) as { id: string };
  assert.deepEqual((await stored(id)).imageLabels, { "/ref": { role: "requirement" } });
  const bad = await app.request("/api/tasks/tasks", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Bad", imageUrls: [], imageLabelsSet: { "/ref": { role: "requirement" } } }),
  });
  assert.equal(bad.status, 400);
});
