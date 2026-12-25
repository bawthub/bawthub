import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import {
  EXPECTED_CATALOG_FILE, FRONTEND_TABLES, MIGRATION_AUDIT_FILE, MIGRATION_CLASSES, UNMODELLED_INDEXES, additiveLintViolations, tableRemovalLintViolations,
  frontendModelTables, migrationNames, migrationSha256, qualifiedName, quoteIdentifier, readMigrationAudit,
} from "./tenant-db-catalog.mjs";

const migrationsDir = new URL("../prisma/migrations/", import.meta.url);

test("frontend tables are the schema's models plus implicit join tables", () => {
  assert.deepEqual(frontendModelTables("model A {\n}\nmodel Bee {\n}\n// model C {\n"), ["A", "Bee", "_TaskDependencies"]);
  assert.ok(FRONTEND_TABLES.has("AgentTask") && FRONTEND_TABLES.has("_TaskDependencies"));
  assert.ok(!FRONTEND_TABLES.has("_prisma_migrations"));
});

test("the unmodelled-index list is exactly the HNSW indexes the migrations create", () => {
  const created = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => [...readFileSync(new URL(`${entry.name}/migration.sql`, migrationsDir), "utf8")
      .matchAll(/CREATE INDEX "(\w+)"\s+ON "\w+" USING hnsw/g)].map((match) => match[1]));
  assert.deepEqual([...created].sort(), [...UNMODELLED_INDEXES].sort());
});

test("the runtime image carries the tenant DB tools, their local imports and the expected catalog", () => {
  const dockerfile = readFileSync(new URL("../Dockerfile.vite", import.meta.url), "utf8");
  const copied = new Set([...dockerfile.matchAll(/^COPY --from=builder \S+ \/app\/scripts\/([\w.-]+) \.\/scripts\/\1$/gm)].map((m) => m[1]));
  for (const tool of ["tenant-db-init.mjs", "tenant-db-inventory.mjs", "tenant-db-preview-role.mjs"]) assert.ok(copied.has(tool), `${tool} is copied`);
  for (const script of copied) {
    const source = readFileSync(new URL(script, import.meta.url), "utf8");
    for (const [, local] of source.matchAll(/from "\.\/([\w.-]+)"/g)) assert.ok(copied.has(local), `${script} imports ${local}, which must be copied`);
  }
  // The expected catalog lives in prisma/, which the image copies whole next to the migrations.
  assert.match(dockerfile, /^COPY --from=builder \S+ \/app\/prisma \.\/prisma$/m);
  assert.equal(new URL(".", EXPECTED_CATALOG_FILE).href, new URL("../prisma/", import.meta.url).href);
  assert.equal(new URL(".", MIGRATION_AUDIT_FILE).href, new URL("../prisma/", import.meta.url).href);
});

test("every committed migration is audited at its exact bytes, and additive ones pass the lint", () => {
  const { audit } = readMigrationAudit();
  assert.deepEqual(Object.keys(audit).sort(), migrationNames(), "add a tenant-migration-audit.json entry for each new or edited migration");
  for (const name of migrationNames()) {
    assert.equal(audit[name].sha256, migrationSha256(name), `${name} changed since its audit`);
    assert.ok(MIGRATION_CLASSES.has(audit[name].class), `${name} class`);
    const sql = readFileSync(new URL(`${name}/migration.sql`, migrationsDir), "utf8");
    if (audit[name].class === "schema-additive") assert.deepEqual(additiveLintViolations(sql), [], name);
    if (audit[name].class === "table-removal") assert.deepEqual(tableRemovalLintViolations(sql), [], name);
  }
});

test("a table-removal migration may drop only whole historic tables", () => {
  assert.deepEqual(tableRemovalLintViolations('DROP TABLE "KeepTaskImport";\nCREATE TABLE "T" ("a" TEXT);'), []);
  assert.deepEqual(tableRemovalLintViolations('DROP TABLE "AgentTask";'), ["DROP TABLE AgentTask (not historic)"]);
  assert.deepEqual(tableRemovalLintViolations('ALTER TABLE "T" DROP COLUMN "a";\nDELETE FROM "T";'), ["DROP", "DELETE"]);
});

test("the additive lint flags data-transforming statements, not FK actions, index methods or quoted names", () => {
  assert.deepEqual(additiveLintViolations('ALTER TABLE "T" ALTER COLUMN version TYPE integer USING (version + 1);'), ["ALTER COLUMN", "USING"]);
  assert.deepEqual(additiveLintViolations('UPDATE "T" SET a = 1;\nINSERT INTO "T" VALUES (1);\nDELETE FROM "T";'), ["UPDATE", "INSERT", "DELETE"]);
  assert.deepEqual(additiveLintViolations('DROP TABLE "T";\nALTER TABLE "T" RENAME TO "U";\nDO $$ BEGIN END $$;'), ["DROP", "RENAME", "DO"]);
  assert.deepEqual(additiveLintViolations('CREATE DOMAIN d AS text CHECK (VALUE <> \'\');\nCREATE CONSTRAINT TRIGGER t AFTER INSERT ON "T" FOR EACH ROW EXECUTE FUNCTION f();'),
    ["CREATE DOMAIN", "CREATE CONSTRAINT TRIGGER", "INSERT"]);
  assert.deepEqual(additiveLintViolations([
    '-- UPDATE in a comment',
    'CREATE TABLE "T" ("updatedAt" TIMESTAMP(3), "delete" TEXT DEFAULT \'DROP\');',
    'CREATE INDEX "i" ON "T" USING hnsw ("e" vector_cosine_ops);',
    'ALTER TABLE "T" ADD CONSTRAINT "f" FOREIGN KEY ("a") REFERENCES "U"("id") ON DELETE SET NULL ON UPDATE CASCADE;',
  ].join("\n")), []);
});

test("identifiers are double-quoted with embedded quotes doubled", () => {
  assert.equal(quoteIdentifier('we"ird'), '"we""ird"');
  assert.equal(qualifiedName('we"ird'), '"public"."we""ird"');
  assert.throws(() => quoteIdentifier(""), /Invalid database identifier/);
  assert.throws(() => quoteIdentifier("a\0b"), /Invalid database identifier/);
});
