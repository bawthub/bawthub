// TASK-1169 S2b: kind=docker health checks move onto Compose service ids. An
// untouched legacy default becomes its service default (still untouched); an
// operator's row converts only on a unique fresh inventory match, with an
// activity row; ambiguous or unobservable rows stay docker and nothing is
// written. Applies the real migrations to a fresh database (pgTestDatabase.ts:
// set TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise).
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { OpsHealthClient, OpsServiceInstance } from "./opsHealth";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let health: typeof import("./systemHealth");
let prisma: typeof import("./prisma")["prisma"];

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1169");
  process.env.DATABASE_URL = db.url;
  health = await import("./systemHealth");
  ({ prisma } = await import("./prisma"));
});

after(async () => {
  if (skip) return;
  await prisma.$disconnect();
  await db?.close();
});

beforeEach(async () => {
  if (skip) return;
  await db!.raw.query(`DELETE FROM "HealthCheck"`);
  await db!.raw.query(`DELETE FROM "AgentActivity" WHERE type = 'health_check.converted'`);
});

const SHIPPED = "2026-10-18 14:04:28.172";
const EDITED = "2026-10-20 09:00:00";

async function insert(row: Record<string, unknown>): Promise<void> {
  const columns = Object.keys(row);
  await db!.raw.query(
    `INSERT INTO "HealthCheck" (${columns.map((c) => `"${c}"`).join(", ")})
     VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(row),
  );
}

function legacy(slug: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const seed = health.LEGACY_DOCKER_DEFAULT_HEALTH_CHECKS.find((s) => s.slug === slug)!;
  return { id: `hc-${slug}`, slug, name: seed.name, group: seed.group, kind: seed.kind, target: seed.target,
    config: "{}", enabled: true, critical: seed.critical, position: 1, createdAt: SHIPPED, updatedAt: SHIPPED, ...overrides };
}

const instance = (name: string): OpsServiceInstance =>
  ({ instanceId: "0123456789abcdef", name, state: "running", health: null, startedAt: null, restartCount: 0 });

/** A fake client: `services` is the fresh inventory, or an Error for an unavailable one. */
function ops(services: Record<string, string[]> | Error): OpsHealthClient & { calls: number } {
  const fake = {
    calls: 0,
    async services() {
      fake.calls++;
      if (services instanceof Error) throw services;
      return new Map(Object.entries(services).map(([id, names]) => [id, names.map(instance)]));
    },
  };
  return fake as unknown as OpsHealthClient & { calls: number };
}

async function rows() {
  const { rows } = await db!.raw.query(
    `SELECT slug, kind, target, name, "createdAt" = "updatedAt" AS untouched FROM "HealthCheck" ORDER BY slug`);
  return rows as { slug: string; kind: string; target: string; name: string; untouched: boolean }[];
}

async function activityMeta() {
  const { rows } = await db!.raw.query(`SELECT meta FROM "AgentActivity" WHERE type = 'health_check.converted'`);
  return rows.map((r: { meta: unknown }) => r.meta);
}

test("an untouched legacy default becomes its service default, stays untouched, without asking ops", { skip }, async () => {
  await insert(legacy("llm-bawt.redis"));
  await insert(legacy("bawthub.frontend-dev"));
  const client = ops(new Error("ops down"));
  assert.deepEqual(await health.upgradeLegacyDockerHealthChecks(prisma, client), { converted: 2, complete: true });
  assert.equal(client.calls, 0);
  assert.deepEqual((await rows()).map((r) => [r.slug, r.kind, r.target, r.untouched]), [
    ["bawthub.frontend-dev", "service", "bawthub.frontend", true],
    ["llm-bawt.redis", "service", "llm-bawt.redis", true],
  ]);
  assert.deepEqual(await activityMeta(), []);
  // Still the shipped default, so a later retirement prune would recognise it.
  assert.deepEqual(await health.upgradeLegacyDockerHealthChecks(prisma, client), { converted: 0, complete: true });
});

test("an edited row converts on a unique fresh match, keeps its edits, and records an activity row", { skip }, async () => {
  await insert(legacy("llm-bawt.redis", { name: "My Redis", target: "cache-redis-1", updatedAt: EDITED }));
  const result = await health.upgradeLegacyDockerHealthChecks(prisma, ops({ "cache.redis": ["cache-redis-1"], "cache.web": ["cache-web-1"] }));
  assert.deepEqual(result, { converted: 1, complete: true });
  assert.deepEqual((await rows()).map((r) => [r.kind, r.target, r.name, r.untouched]), [["service", "cache.redis", "My Redis", false]]);
  assert.deepEqual(await activityMeta(), [{ healthCheckId: "hc-llm-bawt.redis", slug: "llm-bawt.redis", fromKind: "docker",
    fromTarget: "cache-redis-1", toKind: "service", toTarget: "cache.redis" }]);
});

test("a failed audit insert rolls the conversion back and the next pass retries", { skip }, async () => {
  await insert({ id: "hc-mine", slug: "mine.box", name: "Box", group: "Mine", kind: "docker", target: "box", createdAt: EDITED, updatedAt: EDITED });
  await db!.raw.query(`ALTER TABLE "AgentActivity" ADD CONSTRAINT t1169_no_audit CHECK (type <> 'health_check.converted') NOT VALID`);
  try {
    await assert.rejects(prisma.$transaction((tx) => health.upgradeLegacyDockerHealthChecks(tx, ops({ "p.box": ["box"] }))));
    assert.deepEqual((await rows()).map((r) => [r.kind, r.target]), [["docker", "box"]]);
  } finally {
    await db!.raw.query(`ALTER TABLE "AgentActivity" DROP CONSTRAINT t1169_no_audit`);
  }
  assert.deepEqual(await health.upgradeLegacyDockerHealthChecks(prisma, ops({ "p.box": ["box"] })), { converted: 1, complete: true });
  assert.deepEqual((await rows()).map((r) => [r.kind, r.target]), [["service", "p.box"]]);
  assert.equal((await activityMeta()).length, 1);
});

test("an operator row with no match or an ambiguous match stays docker", { skip }, async () => {
  await insert({ id: "hc-mine", slug: "mine.box", name: "Box", group: "Mine", kind: "docker", target: "box", createdAt: EDITED, updatedAt: EDITED });
  await insert({ id: "hc-dup", slug: "mine.dup", name: "Dup", group: "Mine", kind: "docker", target: "dup", createdAt: EDITED, updatedAt: EDITED });
  const result = await health.upgradeLegacyDockerHealthChecks(prisma, ops({ "a.dup": ["dup"], "b.dup": ["dup"], "a.other": ["other"] }));
  assert.deepEqual(result, { converted: 0, complete: true });
  assert.deepEqual((await rows()).map((r) => [r.slug, r.kind, r.target]), [["mine.box", "docker", "box"], ["mine.dup", "docker", "dup"]]);
  assert.deepEqual(await activityMeta(), []);
});

test("an unavailable inventory writes nothing to operator rows and reports the pass incomplete", { skip }, async () => {
  await insert({ id: "hc-mine", slug: "mine.box", name: "Box", group: "Mine", kind: "docker", target: "box", createdAt: EDITED, updatedAt: EDITED });
  assert.deepEqual(await health.upgradeLegacyDockerHealthChecks(prisma, ops(new Error("ops health observation is stale"))), { converted: 0, complete: false });
  assert.deepEqual((await rows()).map((r) => [r.kind, r.target]), [["docker", "box"]]);
});

test("an edit that lands between read and write wins", { skip }, async () => {
  await insert({ id: "hc-mine", slug: "mine.box", name: "Box", group: "Mine", kind: "docker", target: "box", createdAt: EDITED, updatedAt: EDITED });
  const racing = ops({ "p.box": ["box"] });
  const services = racing.services.bind(racing);
  racing.services = async () => {
    await db!.raw.query(`UPDATE "HealthCheck" SET target = 'box2', "updatedAt" = now() WHERE id = 'hc-mine'`);
    return services();
  };
  assert.deepEqual(await health.upgradeLegacyDockerHealthChecks(prisma, racing), { converted: 0, complete: true });
  assert.deepEqual((await rows()).map((r) => [r.kind, r.target]), [["docker", "box2"]]);
});
