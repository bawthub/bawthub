// TASK-3921: two servers share one database and both push verdicts to the same
// windows, but only one writes monitor state. Both must name an outage by the
// same episode, or a dismissed alert returns with the other server's verdict.
// Uses pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY cluster.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let health: typeof import("./systemHealth");
let server: Server;
let status = 503;
const writer = process.env.BAWTHUB_MONITORS_WRITER;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t3921");
  process.env.DATABASE_URL = db.url;
  health = await import("./systemHealth");
  health.setVerdictPublisher(async () => {});
  server = createServer((_req, res) => { res.writeHead(status).end("{}"); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  await health.ensureHealthChecksSeeded();
  await db.raw.query(`UPDATE "HealthCheck" SET enabled = false`);
  await db.raw.query(
    `INSERT INTO "HealthCheck" (id, slug, name, "group", kind, target, config, enabled, critical, position, "createdAt", "updatedAt")
     VALUES ('c1', 'test.down', 'Down', 'Test', 'http', $1, '{"failAfter": 2, "recoverAfter": 1}', true, false, 99, now(), now())`,
    [`http://127.0.0.1:${(server.address() as { port: number }).port}/health`]);
});

after(async () => {
  if (writer === undefined) delete process.env.BAWTHUB_MONITORS_WRITER;
  else process.env.BAWTHUB_MONITORS_WRITER = writer;
  if (skip) return;
  health.setVerdictPublisher(null);
  server.close();
  const { prisma } = await import("./prisma");
  await prisma.$disconnect();
  await db?.close();
});

async function run(writes: boolean) {
  process.env.BAWTHUB_MONITORS_WRITER = writes ? "1" : "0";
  return (await health.runSystemHealth()).checks.find((check) => check.slug === "test.down")!;
}
const recorded = async () => (await db!.raw.query(`SELECT "checkedAt" FROM "MonitorState" WHERE slug = 'test.down'`)).rows[0];

test("the server that doesn't write reports the writer's episode and start, and writes nothing", { skip }, async () => {
  assert.equal((await run(false)).episode, undefined, "nothing recorded yet");
  assert.equal(await recorded(), undefined);
  const first = await run(true);
  assert.equal(first.episode, undefined, "one failure isn't an outage yet");
  const written = await run(true);
  assert.ok(written.episode);
  const before = await recorded();
  const read = await run(false);
  assert.deepEqual([read.episode, read.since, read.sinceAtLeast], [written.episode, written.since, false]);
  assert.deepEqual(await recorded(), before);
  assert.equal(written.failingSince, first.since, "the unbroken failures began before the outage was recorded");
  assert.equal(read.failingSince, first.since);
});

test("a recovery starts the failing time over", { skip }, async () => {
  const old = (await run(true)).failingSince!;
  status = 200;
  assert.equal((await run(true)).episode, undefined);
  status = 503;
  await run(true);
  const next = await run(true);
  assert.ok(next.episode);
  assert.ok(Date.parse(next.failingSince!) > Date.parse(old));
});

test("an episode nobody is keeping current is ignored", { skip }, async () => {
  await db!.raw.query(`UPDATE "MonitorState" SET "checkedAt" = "checkedAt" - interval '1 hour'`);
  assert.equal((await run(false)).episode, undefined);
});
