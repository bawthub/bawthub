// TASK-1534 against real PostgreSQL: a PATCH records what actually changed on
// its own task.updated event, in the write's transaction. Re-sent values
// record nothing; free-form text records only that it changed; a status
// change still gets its own event alongside the field changes; a failed
// audit rolls the whole write back. Applies the real migrations to a fresh
// database (pgTestDatabase.ts: TENANT_PG_TEST_URL must be a THROWAWAY cluster).
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";
import type { PatchTaskInput } from "./patch";

let db: PgTestDatabase | undefined;
let handler: typeof import("./handler");
let seq = 0;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1534");
  process.env.DATABASE_URL = db.url;
  mock.module("./publish", { namedExports: { publishTaskChanged: async () => {} } });
  handler = await import("./handler");
});

after(async () => {
  if (skip) return;
  const { prisma } = await import("../prisma");
  await prisma.$disconnect();
  await db?.close();
});

async function task(): Promise<string> {
  seq += 1;
  const id = `t1534-${seq}`;
  await db!.raw.query(
    `INSERT INTO "AgentTask" ("id","shortId","title","status","priority","description","updatedAt")
     VALUES ($1,$2,'Fixture','QUEUED','MEDIUM','original body',now())`, [id, `TASK-${15340 + seq}`]);
  return id;
}

async function events(id: string) {
  const { rows } = await db!.raw.query<{ type: string; meta: Record<string, unknown> | null }>(
    `SELECT type, meta FROM "AgentActivity" WHERE "taskId"=$1 ORDER BY "createdAt", id`, [id]);
  return rows;
}

const user = { actorType: "user", actorId: "operator" } as const;
const patch = (taskId: string, fields: PatchTaskInput["fields"], extra: Record<string, unknown> = {}) =>
  handler.TaskUpdateHandler.run(user, (ctx) => ctx.patchTask({ taskId, fields, ...extra }));

test("a field edit records compact changes; re-sending the same values records nothing", { skip }, async () => {
  const id = await task();
  await patch(id, { priority: "HIGH", description: "a much longer secret body ".repeat(200) });
  const [ev] = await events(id);
  assert.equal(ev.type, "task.updated");
  assert.deepEqual(ev.meta, { changes: [{ field: "priority", from: "MEDIUM", to: "HIGH" }, { field: "description" }] });
  assert.ok(!JSON.stringify(ev.meta).includes("secret"));

  await patch(id, { priority: "HIGH", title: "Fixture" });
  assert.equal((await events(id)).length, 1, "no-op write adds no event");
});

test("a status change and a field edit in one write record both, with dependencies by short id", { skip }, async () => {
  const dep = await task();
  const id = await task();
  await patch(id, { status: "IN_PROGRESS", outcome: "done thing" }, { dependsOnIds: [dep] });
  const rows = await events(id);
  assert.deepEqual(rows.map((r) => r.type).sort(), ["task.status_changed", "task.updated"]);
  const updated = rows.find((r) => r.type === "task.updated")!;
  assert.deepEqual(updated.meta, { changes: [
    { field: "outcome" },
    { field: "dependsOn", added: [`TASK-${15340 + seq - 1}`], removed: [] },
  ] });
});

test("dependency and step writes outside PATCH record compact events", { skip }, async () => {
  const dep = await task();
  const id = await task();
  const depShort = `TASK-${15340 + seq - 1}`;
  await handler.TaskUpdateHandler.run(user, (ctx) => ctx.connectDependency(id, dep));
  await handler.TaskUpdateHandler.run(user, (ctx) => ctx.connectDependency(id, dep));
  await handler.TaskUpdateHandler.run(user, (ctx) => ctx.disconnectDependency(id, dep));
  const [step] = await handler.TaskUpdateHandler.run(user, (ctx) => ctx.createSteps(id, [{ title: "first" }]));
  await handler.TaskUpdateHandler.run(user, (ctx) => ctx.updateStep(id, step.id, { output: "private output" }));
  await handler.TaskUpdateHandler.run(user, (ctx) => ctx.updateStep(id, step.id, { output: "private output" }));
  const rows = (await events(id)).filter((r) => r.type !== "task.status_changed");
  assert.deepEqual(rows.map((r) => [r.type, r.meta]), [
    ["task.updated", { changes: [{ field: "dependsOn", added: [depShort], removed: [] }] }],
    ["task.updated", { changes: [{ field: "dependsOn", added: [], removed: [depShort] }] }],
    ["step.created", { count: 1, stepIds: [step.id] }],
    ["step.updated", { stepId: step.id, fields: ["output"] }],
  ]);
});

test("concurrent identical step edits record one change, not two (Codex r2)", { skip }, async () => {
  const id = await task();
  const [step] = await handler.TaskUpdateHandler.run(user, (ctx) => ctx.createSteps(id, [{ title: "racy" }]));
  const edit = () => handler.TaskUpdateHandler.run(user, (ctx) => ctx.updateStep(id, step.id, { output: "same" }));
  await Promise.all([edit(), edit(), edit()]);
  const updates = (await events(id)).filter((r) => r.type === "step.updated");
  assert.equal(updates.length, 1, "the waiting writers see the committed value and record nothing");
});

test("bulk step edits keep per-row content attribution and exclude foreign rows from the summary", { skip }, async () => {
  const id = await task();
  const other = await task();
  const [step] = await handler.TaskUpdateHandler.run(user, (ctx) => ctx.createSteps(id, [{ title: "Scope ruling" }]));
  const [foreign] = await handler.TaskUpdateHandler.run(user, (ctx) => ctx.createSteps(other, [{ title: "Other task" }]));
  await handler.TaskUpdateHandler.run(user, (ctx) => ctx.updateSteps(id, [
    { stepId: step.id, output: "recorded content", status: "COMPLETED" },
    { stepId: foreign.id, output: "must not write" },
  ]));
  const rows = (await events(id)).filter((row) => row.type === "step.status_changed");
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.meta), [
    { stepId: step.id, title: "Scope ruling", from: "PENDING", to: "COMPLETED", fields: ["output"] },
    { batch: true, count: 2, stepIds: [step.id] },
  ]);
  const { rows: [untouched] } = await db!.raw.query(`SELECT output FROM "AgentStep" WHERE id=$1`, [foreign.id]);
  assert.equal(untouched.output, null);
});

test("a failed audit insert rolls back the field write", { skip }, async () => {
  const id = await task();
  await db!.raw.query(`CREATE OR REPLACE FUNCTION fail_1534() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'injected audit failure'; END $$`);
  await db!.raw.query(`CREATE TRIGGER fail_1534 BEFORE INSERT ON "AgentActivity" FOR EACH ROW EXECUTE FUNCTION fail_1534()`);
  try {
    await assert.rejects(patch(id, { priority: "LOW" }), /injected audit failure/);
  } finally {
    await db!.raw.query(`DROP TRIGGER fail_1534 ON "AgentActivity"`);
  }
  const { rows } = await db!.raw.query<{ priority: string }>(`SELECT priority::text FROM "AgentTask" WHERE id=$1`, [id]);
  assert.equal(rows[0].priority, "MEDIUM");
});

test("TASK-3558: spec artifact adds and removes apply to the stored list and record one change", { skip }, async () => {
  const id = await task();
  const A = "pg_01AAAAAAAAAAAAAAAAAAAAAAAA";
  const B = "pg_01BBBBBBBBBBBBBBBBBBBBBBBB";
  await patch(id, {}, { specArtifactsEdit: { add: [{ id: A, caption: "Approved mockup" }], remove: [] } });
  await patch(id, {}, { specArtifactsEdit: { add: [{ id: B, revision: 2 }], remove: [] } });
  const result = await patch(id, {}, { specArtifactsEdit: { add: [{ id: B, revision: 3 }], remove: [A] } });
  assert.deepEqual(result.task.specArtifacts, [{ id: B, revision: 3 }]);
  const evs = await events(id);
  assert.equal(evs.length, 3);
  assert.deepEqual(evs[2].meta, { changes: [{ field: "specArtifacts" }] });
  // An edit that changes nothing writes and records nothing.
  await patch(id, {}, { specArtifactsEdit: { add: [{ id: B, revision: 3 }], remove: [] } });
  assert.equal((await events(id)).length, 3);
});
