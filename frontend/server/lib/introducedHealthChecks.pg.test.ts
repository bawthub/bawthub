// TASK-1704: a default introduced after an install seeded its HealthCheck table
// is added when absent (existing installs get the maintenance bell check), and
// an operator's disabled copy is left alone. Real migrations on a throwaway DB
// (pgTestDatabase.ts: TENANT_PG_TEST_URL; skipped otherwise).
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let health: typeof import("./systemHealth");

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1704");
  process.env.DATABASE_URL = db.url;
  health = await import("./systemHealth");
});

after(async () => {
  if (skip) return;
  const { prisma } = await import("./prisma");
  await prisma.$disconnect();
  await db?.close();
});

beforeEach(async () => {
  if (skip) return;
  await db!.raw.query(`DELETE FROM "HealthCheck"`);
});

async function slugs(): Promise<Map<string, { enabled: boolean; position: number }>> {
  const { rows } = await db!.raw.query(`SELECT slug, enabled, position FROM "HealthCheck"`);
  return new Map(rows.map((r: { slug: string; enabled: boolean; position: number }) => [r.slug, r]));
}

test("an already-seeded install gets the introduced default appended", { skip }, async () => {
  await db!.raw.query(
    `INSERT INTO "HealthCheck" (id, slug, name, "group", kind, target, config, enabled, critical, position, "createdAt", "updatedAt")
     VALUES ('hc-custom', 'custom.thing', 'Custom', 'Core', 'http', 'http://x', '{}', true, false, 7, now(), now())`,
  );
  await health.ensureHealthChecksSeeded();
  const rows = await slugs();
  assert.equal(rows.size, 2, "only the introduced default is added, not the whole seed set");
  assert.deepEqual(rows.get("llm-bawt.maintenance"), { slug: "llm-bawt.maintenance", enabled: true, position: 8 });
  assert.equal(await health.addIntroducedDefaults(), 0, "idempotent");
});

test("a disabled introduced default is never re-enabled or duplicated", { skip }, async () => {
  await health.ensureHealthChecksSeeded();
  await db!.raw.query(`UPDATE "HealthCheck" SET enabled = false WHERE slug = 'llm-bawt.maintenance'`);
  await health.ensureHealthChecksSeeded();
  assert.equal((await slugs()).get("llm-bawt.maintenance")?.enabled, false);
  assert.ok(health.isIntroducedDefault("llm-bawt.maintenance"));
  assert.equal(health.isIntroducedDefault("llm-bawt.app"), false);
});
