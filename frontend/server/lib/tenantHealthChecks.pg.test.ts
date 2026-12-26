// TASK-2141: a tenant seeded with the host defaults adopts its own. Untouched
// rows are retargeted to the tenant's project (still untouched) or deleted
// when the tenant doesn't run that service; edited rows stay; a second pass
// and a host install are no-ops. Applies the real migrations to a fresh
// database (pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY cluster;
// skipped otherwise).
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let health: typeof import("./systemHealth");
let prisma: typeof import("./prisma")["prisma"];

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t2141");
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
});

const SHIPPED = "2026-10-18 14:04:28.172";
const TENANT = { TENANT_NAME: "t1" };

async function seedHost(): Promise<void> {
  for (const [position, seed] of health.DEFAULT_HEALTH_CHECKS.entries()) {
    await db!.raw.query(
      `INSERT INTO "HealthCheck" (id, slug, name, "group", kind, target, config, enabled, critical, position, "createdAt", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, $9, $10, $10)`,
      [`hc-${position}`, seed.slug, seed.name, seed.group, seed.kind, seed.target,
        JSON.stringify(seed.config ?? {}), seed.critical, position, SHIPPED],
    );
  }
}

type Stored = { slug: string; name: string; target: string; config: Record<string, unknown>; untouched: boolean };

async function rows(): Promise<Map<string, Stored>> {
  const { rows } = await db!.raw.query(
    `SELECT slug, name, target, config, "updatedAt" = "createdAt" AS untouched FROM "HealthCheck" ORDER BY slug`);
  return new Map(rows.map((r: Stored) => [r.slug, r]));
}

test("a host-seeded tenant ends with exactly its own defaults, still untouched", { skip }, async () => {
  await seedHost();
  assert.ok(await health.adoptTenantDefaultHealthChecks(prisma, TENANT) > 0);
  const stored = await rows();
  const expected = health.defaultHealthChecks(TENANT);
  assert.deepEqual([...stored.keys()].sort(), expected.map((s) => s.slug).sort());
  for (const seed of expected) {
    const row = stored.get(seed.slug)!;
    assert.deepEqual([row.name, row.target, row.config, row.untouched], [seed.name, seed.target, seed.config ?? {}, true], seed.slug);
  }
  assert.equal(await health.adoptTenantDefaultHealthChecks(prisma, TENANT), 0);
});

test("edited rows stay as the operator left them", { skip }, async () => {
  await seedHost();
  await db!.raw.query(`UPDATE "HealthCheck" SET "updatedAt" = '2026-10-20 09:00:00' WHERE slug = 'bawthub.traefik'`);
  await db!.raw.query(`UPDATE "HealthCheck" SET target = 'llm-bawt.my-app' WHERE slug = 'llm-bawt.app'`);
  await health.adoptTenantDefaultHealthChecks(prisma, TENANT);
  const stored = await rows();
  assert.equal(stored.get("bawthub.traefik")!.target, "bawthub.traefik");
  assert.equal(stored.get("llm-bawt.app")!.target, "llm-bawt.my-app");
  assert.equal(stored.get("llm-bawt.redis")!.target, "t1.redis");
});

test("a host install is untouched", { skip }, async () => {
  await seedHost();
  assert.equal(await health.adoptTenantDefaultHealthChecks(prisma, {}), 0);
  assert.equal((await rows()).size, health.DEFAULT_HEALTH_CHECKS.length);
});
