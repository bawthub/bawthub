#!/usr/bin/env node
// TASK-1122: refuse shared/unmanaged databases before applying tenant migrations.
// Runs once per bootstrap, before app or frontend is started. Never modifies an
// existing database: only creates the missing local frontend database.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import {
  FRONTEND_TABLES, HISTORIC_FRONTEND_TABLES, assertDistinctDatabases, connectionsFromEnv, introspectSchema,
  migrationNames, pinSearchPath, publicTables, qualifiedName, quoteIdentifier, readExpectedCatalog,
} from "./tenant-db-catalog.mjs";

/**
 * bootstrap.sh skips `prisma migrate deploy` when it reads this exact line.
 * Prisma refuses every deploy while its history holds a failed migration, even
 * a newer release's, which would block going back after that release's update
 * failed. The failed record itself stays: Prisma may have applied part of that
 * migration, so nothing here may let it run a second time (TASK-3971).
 */
export const NOTHING_TO_MIGRATE = "[tenant-db] nothing to migrate: a newer release already has every migration of this version";

/** Migrations in the database's history that this image does not have: a newer release ran here. */
export function newerMigrations(recorded, known = migrationNames()) {
  const names = new Set(known);
  return [...new Set(recorded)].filter((name) => !names.has(name));
}

/**
 * Migrations that started and never finished (an error or a power cut). Prisma
 * refuses every deploy while one is there, and may have applied part of it.
 */
export function assertNoInterruptedMigration(recorded) {
  const names = recorded.filter((row) => !row.applied && !row.rolledBack).map((row) => row.name);
  if (!names.length) return;
  throw new Error(`An earlier database update did not finish (${names.join(", ")}), so this one cannot continue. Nothing was changed. Put back the copy of the databases saved before that update (in deploy/.update/databases), as docs/INSTALL.md describes under "Put back a copy of the databases", then run this again.`);
}

/**
 * `newer` is newerMigrations() for the frontend database. When it is not
 * empty, tables this image does not know belong to that newer release.
 */
export function assertFrontendOwnership(appTables, frontendTables, newer = []) {
  const mixed = appTables.filter((table) => FRONTEND_TABLES.has(table));
  if (mixed.length) {
    throw new Error(`App database contains frontend tables (${mixed.slice(0, 5).join(", ")}). Existing shared-DB tenants require the separate TASK-1127 migration; nothing was changed. Run ./bootstrap.sh migrate-db for an inventory.`);
  }
  const unmanaged = frontendTables.filter((table) => !FRONTEND_TABLES.has(table)
    && !HISTORIC_FRONTEND_TABLES.has(table) && table !== "_prisma_migrations");
  if (unmanaged.length && !newer.length) {
    throw new Error(`Frontend database contains unmanaged tables (${unmanaged.slice(0, 5).join(", ")}); refusing Prisma migrations. Move data only through an explicit migration (TASK-1127).`);
  }
  if (frontendTables.length && !frontendTables.includes("_prisma_migrations")) {
    throw new Error("Frontend database has tables but no Prisma migration history. Existing installations must be baselined through TASK-1127; nothing was changed. Run ./bootstrap.sh migrate-db for an inventory.");
  }
}

const mustBeFilled = (column) => Boolean(column?.notNull && column.default === null && !column.identity && !column.generated);

/**
 * What a newer release removed or changed that this version cannot run with.
 * `expected` is this image's own catalog, `actual` the live database. Anything
 * only added is fine, except a column every new row must fill.
 */
export function incompatibleChanges(expected, actual) {
  const problems = [];
  for (const [name, table] of Object.entries(expected.tables)) {
    const live = actual.tables[name];
    if (!live) {
      problems.push(`table ${name} is gone`);
      continue;
    }
    const known = new Map(table.columns.map((column) => [column.name, column]));
    const present = new Map(live.columns.map((column) => [column.name, column]));
    for (const column of known.values()) {
      const now = present.get(column.name);
      if (!now) problems.push(`column ${name}.${column.name} is gone`);
      else if (now.type !== column.type) problems.push(`column ${name}.${column.name} changed type`);
    }
    for (const column of present.values()) {
      if (mustBeFilled(column) && !mustBeFilled(known.get(column.name))) problems.push(`column ${name}.${column.name} is now required`);
    }
  }
  for (const [name, labels] of Object.entries(expected.enums)) {
    const live = actual.enums[name] ?? [];
    for (const label of labels) if (!live.includes(label)) problems.push(`value ${name}.${label} is gone`);
  }
  return problems;
}

async function assertUsableByThisVersion(client) {
  await pinSearchPath(client);
  const problems = incompatibleChanges(readExpectedCatalog().catalog, await introspectSchema(client));
  if (!problems.length) return;
  const more = problems.length > 5 ? `, and ${problems.length - 5} more` : "";
  throw new Error(`This version cannot run on this database: a newer release changed parts it needs (${problems.slice(0, 5).join(", ")}${more}). Nothing was changed. Run the newer version again, or restore a database backup from before that update.`);
}

async function recordedMigrations(client, tables) {
  if (!tables.includes("_prisma_migrations")) return [];
  const { rows } = await client.query(`
    SELECT migration_name AS name, finished_at IS NOT NULL AND rolled_back_at IS NULL AS applied,
      rolled_back_at IS NOT NULL AS "rolledBack"
    FROM ${qualifiedName("_prisma_migrations")}`);
  return rows;
}

export async function preflight({ app, frontend, createLocalFrontend }) {
  const appClient = new pg.Client(app);
  await appClient.connect();
  let frontendClient;
  try {
    // Inspect the old database BEFORE creating anything on an existing tenant.
    assertFrontendOwnership(await publicTables(appClient), []);
    if (createLocalFrontend) {
      const { rows } = await appClient.query("SELECT 1 FROM pg_database WHERE datname = $1", [frontend.database]);
      if (!rows.length) {
        await appClient.query(`CREATE DATABASE ${quoteIdentifier(frontend.database)} OWNER ${quoteIdentifier(app.user)}`);
        console.log(`[tenant-db] created local frontend database ${frontend.database}`);
      }
    }
    frontendClient = new pg.Client(frontend);
    await frontendClient.connect();
    await assertDistinctDatabases(appClient, frontendClient);
    const frontendTables = await publicTables(frontendClient);
    const recorded = await recordedMigrations(frontendClient, frontendTables);
    const newer = newerMigrations(recorded.map((row) => row.name));
    assertFrontendOwnership(await publicTables(appClient), frontendTables, newer);
    if (newer.length) console.log(`[tenant-db] a newer release already changed this database (${newer.length} migration(s) this version does not have); keeping its tables`);
    console.log("[tenant-db] app/frontend databases are distinct; frontend migration preflight passed");
    const applied = new Set(recorded.filter((row) => row.applied).map((row) => row.name));
    if (newer.length && migrationNames().every((name) => applied.has(name))) {
      await assertUsableByThisVersion(frontendClient);
      console.log(NOTHING_TO_MIGRATE);
    } else {
      assertNoInterruptedMigration(recorded);
    }
  } finally {
    await frontendClient?.end();
    await appClient.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await preflight({ ...connectionsFromEnv(), createLocalFrontend: process.env.DB_INIT_CREATE === "1" });
  } catch (error) {
    console.error(`[tenant-db] ${error.message}`);
    process.exitCode = 1;
  }
}
