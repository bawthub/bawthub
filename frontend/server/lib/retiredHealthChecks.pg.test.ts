// TASK-1439: a default health check for a service the product no longer ships
// is pruned from existing installs, but only while it is still the untouched
// shipped default; an operator's edited row stays, and a second prune is a
// no-op. Applies the real migrations to a fresh database (pgTestDatabase.ts:
// set TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise).
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let health: typeof import("./systemHealth");
let prisma: typeof import("./prisma")["prisma"];

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1439");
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

async function insert(row: Record<string, unknown>): Promise<void> {
  const columns = Object.keys(row);
  await db!.raw.query(
    `INSERT INTO "HealthCheck" (${columns.map((c) => `"${c}"`).join(", ")})
     VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(row),
  );
}

async function seedRetired(overrides: Record<string, unknown> = {}): Promise<void> {
  const [seed] = health.RETIRED_DEFAULT_HEALTH_CHECKS;
  await insert({
    id: "hc-retired", slug: seed.slug, name: seed.name, group: seed.group, kind: seed.kind,
    target: seed.target, config: "{}", enabled: true, critical: seed.critical, position: 6,
    createdAt: SHIPPED, updatedAt: SHIPPED, ...overrides,
  });
  await insert({
    id: "hc-kept", slug: "bridge.claude-code", name: "Claude Code bridge", group: "Agent bridges", kind: "docker",
    target: "llm-bawt-claude-code-bridge", createdAt: SHIPPED, updatedAt: SHIPPED,
  });
}

async function slugs(): Promise<string[]> {
  const { rows } = await db!.raw.query(`SELECT slug FROM "HealthCheck" ORDER BY slug`);
  return rows.map((r: { slug: string }) => r.slug);
}

test("the untouched retired default is pruned, nothing else, and a second run is a no-op", { skip }, async () => {
  await seedRetired();
  assert.equal(await health.pruneRetiredDefaultHealthChecks(prisma), 1);
  assert.deepEqual(await slugs(), ["bridge.claude-code"]);
  assert.equal(await health.pruneRetiredDefaultHealthChecks(prisma), 0);
  assert.deepEqual(await slugs(), ["bridge.claude-code"]);
});

test("a position shifted by restore-defaults does not protect the row", { skip }, async () => {
  await seedRetired({ position: 40 });
  assert.equal(await health.pruneRetiredDefaultHealthChecks(prisma), 1);
});

for (const [label, overrides] of [
  ["edited later", { updatedAt: "2026-10-20 09:00:00" }],
  ["disabled", { enabled: false }],
  ["retargeted", { target: "my-openclaw" }],
  ["renamed", { name: "Gateway" }],
  ["regrouped", { group: "Mine" }],
  ["made non-critical", { critical: false }],
  ["configured", { config: JSON.stringify({ timeoutMs: 500 }) }],
  ["re-kinded", { kind: "http", target: "http://gateway/health" }],
] as const) {
  test(`an operator-${label} row stays`, { skip }, async () => {
    await seedRetired(overrides);
    assert.equal(await health.pruneRetiredDefaultHealthChecks(prisma), 0);
    assert.deepEqual(await slugs(), ["bridge.claude-code", "bridge.openclaw"]);
  });
}

test("listing health checks prunes the retired default once per install", { skip }, async () => {
  await db!.raw.query(`DELETE FROM "DataChange"`);
  await seedRetired();
  const listed = await health.listHealthChecks();
  // llm-bawt.maintenance: an introduced default is added to a seeded table (TASK-1704).
  assert.deepEqual(listed.map((check) => check.slug), ["bridge.claude-code", "llm-bawt.maintenance"]);
  const { rows } = await db!.raw.query(`SELECT name FROM "DataChange" WHERE name = 'health-checks-retired-defaults'`);
  assert.equal(rows.length, 1);
});

// TASK-2125: the native Codex bridge shipped as a docker default, then as a
// service default; an untouched row of either shape is pruned, an edited one stays.
for (const kind of ["service", "docker"] as const) {
  const codex = () => health.RETIRED_DEFAULT_HEALTH_CHECKS.find((s) => s.slug === "bridge.codex" && s.kind === kind)!;
  const insertCodex = (overrides: Record<string, unknown> = {}) => {
    const seed = codex();
    return insert({
      id: `hc-codex-${kind}`, slug: seed.slug, name: seed.name, group: seed.group, kind: seed.kind,
      target: seed.target, config: "{}", enabled: true, critical: seed.critical, position: 4,
      createdAt: SHIPPED, updatedAt: SHIPPED, ...overrides,
    });
  };

  test(`the untouched ${kind} Codex bridge default is pruned`, { skip }, async () => {
    await insertCodex();
    assert.equal(await health.pruneRetiredDefaultHealthChecks(prisma), 1);
    assert.deepEqual(await slugs(), []);
  });

  test(`an edited ${kind} Codex bridge row stays`, { skip }, async () => {
    await insertCodex({ updatedAt: "2026-10-20 09:00:00" });
    assert.equal(await health.pruneRetiredDefaultHealthChecks(prisma), 0);
    assert.deepEqual(await slugs(), ["bridge.codex"]);
  });
}

test("a Codex row with the other shape's target is not a shipped default", { skip }, async () => {
  await insert({
    id: "hc-mixed", slug: "bridge.codex", name: "Codex bridge", group: "Agent bridges", kind: "service",
    target: "llm-bawt-codex-bridge", config: "{}", enabled: true, critical: true, position: 4,
    createdAt: SHIPPED, updatedAt: SHIPPED,
  });
  assert.equal(await health.pruneRetiredDefaultHealthChecks(prisma), 0);
});
