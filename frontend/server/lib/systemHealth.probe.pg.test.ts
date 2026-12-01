// TASK-1712: an explicit probe runs an interval check now; an ordinary run
// keeps reusing its last result until due. Real runSystemHealth against the
// migrations and a local HTTP endpoint. Uses pgTestDatabase.ts: set
// TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, mock, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let health: typeof import("./systemHealth");
let server: Server;
let status = 503;
let hits = 0;
let hold: (() => void) | null = null;
let holding = false;
const unexpectedFetches: string[] = [];

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1712pr");
  process.env.DATABASE_URL = db.url;
  health = await import("./systemHealth");
  // Exercise the loopback probe, not the live app's event endpoint.
  health.setVerdictPublisher(async () => {});
  server = createServer((_req, res) => {
    hits += 1;
    const code = status;
    if (holding) { holding = false; hold = () => res.writeHead(code).end("{}"); return; }
    res.writeHead(code).end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const fixtureUrl = `http://127.0.0.1:${port}/health`;
  const fetchFixture = globalThis.fetch;
  mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== fixtureUrl) {
      unexpectedFetches.push(url);
      throw new Error("only the isolated health fixture may be fetched");
    }
    return fetchFixture(input, init);
  });
  // Seed the defaults without probing them; only enable the loopback fixture.
  await health.ensureHealthChecksSeeded();
  await db.raw.query(`UPDATE "HealthCheck" SET enabled = false`);
  await db.raw.query(
    `INSERT INTO "HealthCheck" (id, slug, name, "group", kind, target, config, enabled, critical, position, "createdAt", "updatedAt")
     VALUES ('probe1', 'test.daily', 'Daily', 'Test', 'http', $1, '{"intervalSeconds": 86400}', true, false, 99, now(), now())`,
    [fixtureUrl]);
});

after(async () => {
  if (skip) return;
  mock.restoreAll();
  health?.setVerdictPublisher(null);
  server?.close();
  if (db) {
    const { prisma } = await import("./prisma");
    await prisma.$disconnect();
    await db.close();
  }
  assert.deepEqual(unexpectedFetches, [], "no live HTTP probes were attempted");
});

const row = (p: { checks: { slug: string; status: string }[] }) => p.checks.find((c) => c.slug === "test.daily")?.status;

test("probe reruns a not-yet-due interval check; ordinary runs reuse it", { skip }, async () => {
  assert.equal(row(await health.runSystemHealth()), "down");
  status = 200;
  assert.equal(row(await health.runSystemHealth()), "down", "not due: reused");
  assert.equal(hits, 1);
  const { payload, cached } = await health.getSystemHealth({ fresh: true, probe: "test.daily" });
  assert.deepEqual([cached, row(payload), hits], [false, "ok", 2]);
});

test("a probe during an ordinary run isn't overwritten by that run's older result", { skip }, async () => {
  health.resetIntervalResults();
  status = 503;
  holding = true;
  const ordinary = health.getSystemHealth({ fresh: true });
  while (!hold) await new Promise((r) => setTimeout(r, 10));
  status = 200;
  const forced = health.getSystemHealth({ fresh: true, probe: "test.daily" });
  await new Promise((r) => setTimeout(r, 50));
  hold!();
  assert.equal(row((await ordinary).payload), "down");
  assert.equal(row((await forced).payload), "ok");
  assert.equal(row((await health.getSystemHealth()).payload), "ok", "cache keeps the newer verdict");
  assert.equal(row((await health.getSystemHealth({ fresh: true })).payload), "ok", "next ordinary run reuses the newer result");
});
