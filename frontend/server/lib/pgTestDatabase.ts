// A fresh, fully migrated PostgreSQL database for one *.pg.test.ts file.
//
// Set TENANT_PG_TEST_URL to a superuser URL on a THROWAWAY pgvector cluster
// (same convention as scripts/tenant-db-inventory.pg.test.mjs); without it
// `skip` is set and nothing connects. The database is created from the real
// migrations in prisma/migrations and dropped by close().
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import pg from "pg";

const ADMIN_URL = process.env.TENANT_PG_TEST_URL;
const MIGRATIONS = new URL("../../prisma/migrations/", import.meta.url);

/** The node:test skip option: false when a throwaway cluster is configured. */
export const pgTestSkip: false | string = ADMIN_URL ? false : "TENANT_PG_TEST_URL not set";

export interface PgTestDatabase {
  /** Connection URL for the new database (for DATABASE_URL). */
  url: string;
  /** A raw client on it, for fixtures, injected faults and holding locks. */
  raw: pg.Client;
  close(): Promise<void>;
}

/** Create and migrate `<prefix>_<random>`; call only when pgTestSkip is false. */
export async function createPgTestDatabase(prefix: string, options: { timezone?: string } = {}): Promise<PgTestDatabase> {
  const name = `${prefix}_${randomBytes(4).toString("hex")}`;
  const url = new URL(ADMIN_URL!);
  url.pathname = `/${name}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);
  if (options.timezone) await admin.query(`ALTER DATABASE "${name}" SET timezone TO '${options.timezone}'`);
  const raw = new pg.Client({ connectionString: url.toString() });
  await raw.connect();
  for (const dir of readdirSync(MIGRATIONS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    await raw.query(readFileSync(new URL(`${dir}/migration.sql`, MIGRATIONS), "utf8"));
  }
  return {
    url: url.toString(),
    raw,
    async close() {
      await raw.end();
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      await admin.end();
    },
  };
}
