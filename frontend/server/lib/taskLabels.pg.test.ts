// TASK-4931 task labels against real PostgreSQL, through the routes. Applies
// the real migrations to a fresh database (pgTestDatabase.ts: set
// TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise).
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
  db = await createPgTestDatabase("t4931");
  process.env.DATABASE_URL = db.url;
  const realBotInfo = await import("./botInfo");
  mock.module("./botInfo", { namedExports: { ...realBotInfo, getBotDefaultModel: async () => null } });
  // The post-commit publish must not reach a live llm-bawt.
  mock.module("./taskWrites/publish", { namedExports: { publishTaskChanged: async () => {}, publishProjectChanged: async () => {} } });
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

const send = (method: string, path: string, body: unknown) => app.request(`/api/tasks/tasks${path}`, {
  method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});
type Card = { id: string; shortId: string; title: string; labels: string[] };

async function create(title: string, labels?: string[]): Promise<Card> {
  const res = await send("POST", "", { title, labels });
  assert.ok(res.ok, await res.clone().text());
  return res.json() as Promise<Card>;
}

test("labels are added, removed, searched and filtered", { skip }, async () => {
  const phone = await create("Dark mode", ["Phone", "bot  idea"]);
  const idea = await create("Bigger buttons", ["bot idea"]);
  const plain = await create("Phone rings twice");
  assert.deepEqual([phone.labels, plain.labels], [["phone", "bot idea"], []]);

  // Two writers at once: neither loses the other's label.
  await Promise.all(["one", "two", "three"].map((label) => send("PATCH", `/${plain.id}`, { labelsAdd: [label] })));
  const edited = await (await send("PATCH", `/${plain.id}`, { labelsRemove: ["TWO"], labelsAdd: ["one"] })).json() as Card;
  assert.deepEqual([...edited.labels].sort(), ["one", "three"]);
  assert.equal((await send("PATCH", `/${plain.id}`, { labels: [] })).status, 400);

  const activity = await prisma.agentActivity.findMany({ where: { taskId: plain.id, type: "task.updated" } });
  assert.ok(activity.some((a) => JSON.stringify(a.meta).includes('"labels"')), "an edit is in the card's history");

  const list = async (query: string) => {
    const res = await app.request(`/api/tasks/tasks?${new URLSearchParams(query)}`);
    assert.equal(res.status, 200, query);
    const body = await res.json() as { tasks: Card[]; total: number; labelFilter: string | null };
    assert.equal(body.total, body.tasks.length, query);
    return { titles: body.tasks.map((t) => t.title).sort(), labelFilter: body.labelFilter };
  };
  assert.deepEqual(await list("label=Bot Idea"), { titles: [idea.title, phone.title], labelFilter: "bot idea" });
  assert.deepEqual(await list("label=nobody"), { titles: [], labelFilter: "nobody" });
  for (const sort of ["", "&sort=relevance"]) {
    assert.deepEqual((await list(`q=label:"bot idea"${sort}`)).titles, [idea.title, phone.title]);
    assert.deepEqual((await list(`q=label:"bot idea" label:phone${sort}`)).titles, [phone.title]);
    assert.deepEqual((await list(`q=label:"bot idea" buttons${sort}`)).titles, [idea.title]);
    assert.deepEqual((await list(`q=phone${sort}`)).titles, [phone.title, plain.title], "plain words find labels and text");
    assert.deepEqual((await list(`q=label:bot${sort}`)).titles, [], "label: is the whole name");
  }
  assert.deepEqual((await list("q=phone&label=bot idea")).titles, [phone.title], "a search and the filter both apply");

  const { listLabels } = await import("./taskStore");
  await send("PATCH", `/${idea.id}`, { status: "DELETED" });
  assert.deepEqual(await listLabels(), ["bot idea", "one", "phone", "three"].map((label) => ({ label, count: 1 })));
});
