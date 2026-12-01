#!/usr/bin/env node
// Tenant migration drift guard.
//
// Production applies schema.prisma with `db push`; tenants apply only the
// committed migrations (`prisma migrate deploy` in deploy/bootstrap.sh). If a
// schema change lands without a migration, a fresh tenant boots with missing
// tables and broken screens while every prod check stays green. This applies
// all migrations to an EMPTY throwaway database (DATABASE_URL), diffs it against
// schema.prisma and fails on anything except known, intentional drift.
//
// It then checks prisma/tenant-expected-catalog.json (the catalog the
// `migrate-db` inventory compares old tenants against) against the same freshly
// migrated database. After changing a migration, regenerate it with --write-catalog
// and audit the migration in prisma/tenant-migration-audit.json.
//
// Usage: DATABASE_URL=postgresql://…/empty_db node scripts/check-tenant-migrations.mjs [--write-catalog]
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";
import { nodePgConnectionString } from "../src/lib/nodePgUrl.mjs";
import {
  EXPECTED_CATALOG_FILE, UNMODELLED_INDEXES, catalogJson, introspectSchema, migrationNames, pinSearchPath, qualifiedName,
} from "./tenant-db-catalog.mjs";

// Prisma cannot model pgvector HNSW indexes, so the diff always wants to drop
// the ones the baseline migration creates. Those are the only allowed drift.
const ALLOWED_DRIFT = new Set(UNMODELLED_INDEXES.map((name) => `DROP INDEX "${name}";`));

/** Return the SQL statements in a `migrate diff --script` output that are real drift. */
export function unexpectedDrift(script) {
  return script
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("--"))
    .filter((line) => !ALLOWED_DRIFT.has(line));
}

/** The expected catalog of a database migrated with exactly the committed migrations. */
export async function migratedCatalog(client) {
  await pinSearchPath(client);
  const { rows } = await client.query(
    `SELECT migration_name FROM ${qualifiedName("_prisma_migrations")} WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`);
  const applied = rows.map((row) => row.migration_name);
  const committed = migrationNames();
  if (applied.join("\n") !== committed.join("\n")) {
    throw new Error(`database has migrations [${applied.join(", ")}], expected [${committed.join(", ")}]`);
  }
  return { migrations: committed, ...(await introspectSchema(client)) };
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL must point at an empty throwaway database");
    process.exit(2);
  }
  const frontendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const prisma = path.join(frontendDir, "node_modules", ".bin", "prisma");
  const run = (args) => execFileSync(prisma, args, { cwd: frontendDir, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

  run(["migrate", "deploy"]);
  const script = run(["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.prisma", "--script"]);
  const drift = unexpectedDrift(script);
  if (drift.length) {
    console.error("schema.prisma has changes with no tenant migration. Add one under prisma/migrations/:");
    console.error(script);
    process.exit(1);
  }
  console.log("tenant migrations match schema.prisma");

  const client = new pg.Client({ connectionString: nodePgConnectionString(process.env.DATABASE_URL) });
  await client.connect();
  let actual;
  try {
    actual = catalogJson(await migratedCatalog(client));
  } finally {
    await client.end();
  }
  if (process.argv.includes("--write-catalog")) {
    writeFileSync(EXPECTED_CATALOG_FILE, actual);
    console.log(`wrote ${fileURLToPath(EXPECTED_CATALOG_FILE)}`);
    return;
  }
  let committed = "";
  try {
    committed = readFileSync(EXPECTED_CATALOG_FILE, "utf8");
  } catch {
    // reported as a mismatch below
  }
  if (committed !== actual) {
    console.error("prisma/tenant-expected-catalog.json does not match the migrated database.");
    console.error("Regenerate it: DATABASE_URL=<empty throwaway DB> node scripts/check-tenant-migrations.mjs --write-catalog");
    process.exit(1);
  }
  console.log("tenant-expected-catalog.json matches the migrated database");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
