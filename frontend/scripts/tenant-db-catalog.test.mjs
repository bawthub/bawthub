import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  EXPECTED_CATALOG_FILE, FRONTEND_TABLES, HISTORIC_FRONTEND_TABLES,
  frontendModelTables, migrationNames, qualifiedName, quoteIdentifier,
} from "./tenant-db-catalog.mjs";

const migrationsDir = new URL("../prisma/migrations/", import.meta.url);

test("frontend tables are the schema's models plus implicit join tables", () => {
  assert.deepEqual(frontendModelTables("model A {\n}\nmodel Bee {\n}\n// model C {\n"), ["A", "Bee", "_TaskDependencies"]);
  assert.ok(FRONTEND_TABLES.has("AgentTask") && FRONTEND_TABLES.has("_TaskDependencies"));
  assert.ok(!FRONTEND_TABLES.has("_prisma_migrations"));
});

test("the runtime image carries the tenant DB tools, their local imports and the expected catalog", () => {
  const dockerfile = readFileSync(new URL("../Dockerfile.vite", import.meta.url), "utf8");
  const copied = new Set([...dockerfile.matchAll(/^COPY --from=builder \S+ \/app\/scripts\/([\w.-]+) \.\/scripts\/\1$/gm)].map((m) => m[1]));
  for (const tool of ["tenant-db-init.mjs", "tenant-db-preview-role.mjs"]) assert.ok(copied.has(tool), `${tool} is copied`);
  for (const script of copied) {
    const source = readFileSync(new URL(script, import.meta.url), "utf8");
    for (const [, local] of source.matchAll(/from "\.\/([\w.-]+)"/g)) assert.ok(copied.has(local), `${script} imports ${local}, which must be copied`);
  }
  // The expected catalog lives in prisma/, which the image copies whole next to the migrations.
  assert.match(dockerfile, /^COPY --from=builder \S+ \/app\/prisma \.\/prisma$/m);
  assert.equal(new URL(".", EXPECTED_CATALOG_FILE).href, new URL("../prisma/", import.meta.url).href);
});

test("every table a migration drops is listed as historic, so an older install can still update", () => {
  const dropped = migrationNames().flatMap((name) =>
    [...readFileSync(new URL(`${name}/migration.sql`, migrationsDir), "utf8").matchAll(/^\s*DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?"(\w+)"/gim)].map((match) => match[1]));
  assert.ok(dropped.length > 0);
  assert.deepEqual(dropped.filter((name) => !HISTORIC_FRONTEND_TABLES.has(name)), []);
});

test("identifiers are double-quoted with embedded quotes doubled", () => {
  assert.equal(quoteIdentifier('we"ird'), '"we""ird"');
  assert.equal(qualifiedName('we"ird'), '"public"."we""ird"');
  assert.throws(() => quoteIdentifier(""), /Invalid database identifier/);
  assert.throws(() => quoteIdentifier("a\0b"), /Invalid database identifier/);
});
