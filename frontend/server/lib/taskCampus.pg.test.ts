import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase;
let read: typeof import("./taskCampus").readCampusTasks;
let writes: typeof import("./taskWrites/handler").TaskUpdateHandler;
const invalidations: string[][] = [];

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("campus_notes");
  process.env.DATABASE_URL = db.url;
  mock.module("./botInfo", { namedExports: { listBots: async () => [
    { slug: "author-bot", tags: [] }, { slug: "private-bot", tags: ["private"] },
  ] } });
  mock.module("./taskWrites/publish", { namedExports: {
    publishTaskChanged: async (ids: Iterable<string>) => { invalidations.push([...ids]); },
  } });
  ({ readCampusTasks: read } = await import("./taskCampus"));
  ({ TaskUpdateHandler: writes } = await import("./taskWrites/handler"));
});

after(async () => {
  if (!db) return;
  const { prisma } = await import("./prisma");
  await prisma.$disconnect();
  await db.close();
});

const bot = { actorType: "bot", actorId: "author-bot" } as const;
const human = { actorType: "user", actorId: "operator" } as const;
const compactTell = ({ taskId, actor, kind }: { taskId: string; actor: string; kind: string }) => ({ taskId, actor, kind });
const ids = (notes: Array<{ id: string }>) => notes.map(({ id }) => id);

test("canonical notes and post-commit tells use the writer, never the assignee", { skip }, async () => {
  const initial = await read([], [], 0);
  const created = await writes.run(bot, (ctx) => ctx.createTask({ title: "Pick up library passes", agentBotId: "other-bot" }));
  assert.deepEqual(invalidations.at(-1), [created.id]);
  const added = await read(invalidations.at(-1)!, ids(initial.notes), initial.sampledAt);
  assert.equal(added.notes[0].id, created.id);
  assert.equal(added.notes[0].status, "QUEUED");
  assert.deepEqual(added.tells.map(compactTell), [{ taskId: created.id, actor: bot.actorId, kind: "create" }]);
  assert.deepEqual((await read([], [], 0)).tells, [], "hydration and resync have no tells");

  const edit = (title: string) => writes.run(bot, (ctx) => ctx.patchTask({ taskId: created.id, fields: { title } }));
  await edit("Return library passes");
  const changed = await read(invalidations.at(-1)!, ids(added.notes), added.sampledAt);
  assert.equal(changed.notes[0].title, "Return library passes");
  assert.deepEqual(changed.tells.map(compactTell), [{ taskId: created.id, actor: bot.actorId, kind: "update" }]);

  await edit("Return library passes");
  assert.deepEqual((await read([created.id], ids(changed.notes), changed.sampledAt)).tells, [], "no-op invalidation and replay find no new audit");

  await writes.run(bot, (ctx) => ctx.patchTask({ taskId: created.id, fields: { status: "COMPLETED" } }));
  const completed = await read(invalidations.at(-1)!, ids(changed.notes), changed.sampledAt);
  assert.ok(!ids(completed.notes).includes(created.id));
  assert.deepEqual(completed.tells.map(compactTell), [{ taskId: created.id, actor: bot.actorId, kind: "close" }]);
  assert.deepEqual((await read([created.id], [], changed.sampledAt)).tells, [], "a non-board terminal task has no tell");
});

test("quiet refresh skips humans, hidden authors, tombstones, and bookkeeping", { skip }, async () => {
  const before = await read([], [], 0);
  const external = await writes.run(human, (ctx) => ctx.createTask({ title: "Human note" }));
  const hidden = await writes.run({ ...bot, actorId: "private-bot" }, (ctx) => ctx.createTask({ title: "No hidden author in projection" }));
  const deleted = await writes.run(bot, (ctx) => ctx.createTask({ title: "Tombstone" }));
  await writes.run(bot, (ctx) => ctx.softDeleteTask(deleted.id));
  const after = await read([external.id, hidden.id, deleted.id], [deleted.id], before.sampledAt);
  assert.deepEqual(after.tells, []);
  assert.ok(!ids(after.notes).includes(deleted.id));
  assert.ok(ids(after.notes).includes(hidden.id), "canonical task visibility is separate from author visibility");

  const bookkeeping = await writes.run(bot, (ctx) => ctx.patchTask({ taskId: external.id, fields: { planned: true } }));
  assert.equal(bookkeeping.task.planned, true, "the bookkeeping write really changed the task");
  assert.deepEqual((await read([external.id], ids(after.notes), after.sampledAt)).tells, []);
  const baseline = await read([], [], 0);
  await writes.run(bot, (ctx) => ctx.patchTask({ taskId: external.id, fields: { title: "Bot title" } }));
  await writes.run(human, (ctx) => ctx.patchTask({ taskId: external.id, fields: { title: "Latest human title" } }));
  const latest = await read([external.id], ids(baseline.notes), baseline.sampledAt);
  assert.deepEqual(latest.tells, []);
  assert.equal(latest.notes[0].title, "Latest human title");
});
