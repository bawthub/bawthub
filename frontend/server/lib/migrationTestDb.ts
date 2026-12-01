import { PGlite } from "@electric-sql/pglite";

// One in-process database per Node test worker. Prepare the migration schema
// once in before(); each test gets a rollback-only transaction over that schema.
let database: Promise<PGlite> | undefined;

export function prepareMigrationDb(): Promise<PGlite> {
  database ??= (async () => {
    const db = new PGlite();
    await db.exec('CREATE TABLE "AgentTask" ("id" TEXT PRIMARY KEY)');
    return db;
  })();
  return database;
}

export async function withMigrationDb(run: (db: PGlite) => Promise<void>): Promise<void> {
  const db = await prepareMigrationDb();
  await db.query("BEGIN");
  try {
    await run(db);
  } finally {
    await db.query("ROLLBACK");
  }
}

export async function closeMigrationDb(): Promise<void> {
  if (database) await (await database).close();
  database = undefined;
}
