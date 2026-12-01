#!/usr/bin/env node
// TASK-1122: refuse shared/unmanaged databases before applying tenant migrations.
// Runs once per bootstrap, before app or frontend is started. Never modifies an
// existing database: only creates the missing local frontend database.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import {
  FRONTEND_TABLES, assertDistinctDatabases, connectionsFromEnv, publicTables, quoteIdentifier,
} from "./tenant-db-catalog.mjs";

export function assertFrontendOwnership(appTables, frontendTables) {
  const mixed = appTables.filter((table) => FRONTEND_TABLES.has(table));
  if (mixed.length) {
    throw new Error(`App database contains frontend tables (${mixed.slice(0, 5).join(", ")}). Existing shared-DB tenants require the separate TASK-1127 migration; nothing was changed. Run ./bootstrap.sh migrate-db for an inventory.`);
  }
  const unmanaged = frontendTables.filter((table) => !FRONTEND_TABLES.has(table) && table !== "_prisma_migrations");
  if (unmanaged.length) {
    throw new Error(`Frontend database contains unmanaged tables (${unmanaged.slice(0, 5).join(", ")}); refusing Prisma migrations. Move data only through an explicit migration (TASK-1127).`);
  }
  if (frontendTables.length && !frontendTables.includes("_prisma_migrations")) {
    throw new Error("Frontend database has tables but no Prisma migration history. Existing installations must be baselined through TASK-1127; nothing was changed. Run ./bootstrap.sh migrate-db for an inventory.");
  }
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
    assertFrontendOwnership(await publicTables(appClient), await publicTables(frontendClient));
    console.log("[tenant-db] app/frontend databases are distinct; frontend migration preflight passed");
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
