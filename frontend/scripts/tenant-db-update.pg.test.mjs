// Updating between releases, and going back, against real PostgreSQL (TASK-3971).
// Runs the same two commands as bootstrap.sh `up`: tenant-db-init.mjs, then
// `prisma migrate deploy` unless the first says there is nothing to migrate.
// An older release is this tree without the later migrations and the models
// they add, with its own expected catalog, so the test needs no git tags (gate
// checkouts have none) and covers every past release that added a table.
// Set TENANT_PG_TEST_URL to a superuser URL on a THROWAWAY pgvector cluster.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { catalogJson, introspectSchema, migrationNames, pinSearchPath, quoteIdentifier } from "./tenant-db-catalog.mjs";
import { NOTHING_TO_MIGRATE } from "./tenant-db-init.mjs";

const ADMIN_URL = process.env.TENANT_PG_TEST_URL;
const skip = ADMIN_URL ? false : "TENANT_PG_TEST_URL not set";
const FRONTEND_DIR = fileURLToPath(new URL("..", import.meta.url));
const MIGRATIONS = migrationNames();
const GOOGLE_DROP = "20261206_drop_google_tasks_keep_import";
const FUTURE = "99991231_future_release";
const created = [];
let admin;
let root;

const createdTables = (name) => [...readFileSync(join(FRONTEND_DIR, "prisma/migrations", name, "migration.sql"), "utf8")
  .matchAll(/^CREATE TABLE (?:IF NOT EXISTS )?"(\w+)"/gm)].map((match) => match[1]);

/** A release's files: this tree with only `migrations`, plus an optional future one. */
function release(label, migrations, futureSql) {
  const dir = join(root, label);
  mkdirSync(join(dir, "server/lib"), { recursive: true });
  for (const path of ["prisma", "scripts", "prisma.config.ts", "package.json", "server/lib/nodePgUrl.mjs"]) {
    cpSync(join(FRONTEND_DIR, path), join(dir, path), { recursive: true });
  }
  symlinkSync(join(FRONTEND_DIR, "node_modules"), join(dir, "node_modules"));
  let schema = readFileSync(join(dir, "prisma/schema.prisma"), "utf8");
  for (const name of MIGRATIONS.filter((migration) => !migrations.includes(migration))) {
    for (const table of createdTables(name)) schema = schema.replace(new RegExp(`^model ${table} \\{[\\s\\S]*?^\\}\\n`, "m"), "");
    rmSync(join(dir, "prisma/migrations", name), { recursive: true });
  }
  if (futureSql) schema += "\nmodel Future {\n  id String @id\n}\n";
  writeFileSync(join(dir, "prisma/schema.prisma"), schema);
  if (futureSql) {
    mkdirSync(join(dir, "prisma/migrations", FUTURE));
    writeFileSync(join(dir, "prisma/migrations", FUTURE, "migration.sql"), futureSql);
  }
  return dir;
}

async function withClient(database, use) {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${database}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

const sql = (database, text) => withClient(database, async (client) => (await client.query(text)).rows);

/** An older release with the catalog it would have shipped, read from its own fresh install. */
async function olderRelease(label, migrations) {
  const dir = release(label, migrations);
  const db = await install();
  assertStarts(dir, db, `fresh ${label}`);
  const catalog = await withClient(db.frontend, async (client) => {
    await pinSearchPath(client);
    return introspectSchema(client);
  });
  writeFileSync(join(dir, "prisma/tenant-expected-catalog.json"), catalogJson({ migrations, ...catalog }));
  // One pair per release that added a table: kept to the end, they fill the test cluster's 1 GB.
  await drop(Object.values(db));
  return dir;
}

async function drop(names) {
  for (const name of names) await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(name)}`);
}

async function install() {
  const suffix = randomBytes(4).toString("hex");
  const db = { app: `upd_app_${suffix}`, frontend: `upd_web_${suffix}` };
  for (const name of Object.values(db)) {
    await admin.query(`CREATE DATABASE ${quoteIdentifier(name)}`);
    created.push(name);
  }
  return db;
}

function start(dir, db) {
  const url = new URL(ADMIN_URL);
  const env = {
    ...process.env, DB_APP_HOST: url.hostname, DB_APP_PORT: url.port || "5432",
    DB_APP_USER: decodeURIComponent(url.username), DB_APP_PASSWORD: decodeURIComponent(url.password), DB_APP_DATABASE: db.app,
  };
  url.pathname = `/${db.frontend}`;
  env.DATABASE_URL = url.toString();
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: dir, env, encoding: "utf8" });
    return { ok: result.status === 0, output: `${result.stdout}${result.stderr}` };
  };
  const preflight = run(process.execPath, ["scripts/tenant-db-init.mjs"]);
  if (!preflight.ok) return { ...preflight, step: "preflight" };
  if (preflight.output.split("\n").includes(NOTHING_TO_MIGRATE)) return { ...preflight, step: "skipped" };
  return { ...run("node_modules/.bin/prisma", ["migrate", "deploy"]), step: "migrate" };
}

function assertStarts(dir, db, label) {
  const result = start(dir, db);
  assert.ok(result.ok, `${label}: ${result.step} failed\n${result.output}`);
}

/** A second run stops before Prisma and says how to recover. */
function assertStopsUnfinished(dir, db) {
  const again = start(dir, db);
  assert.equal(again.ok, false);
  assert.equal(again.step, "preflight", again.output);
  assert.match(again.output, new RegExp(`did not finish \\(${FUTURE}\\).*Put back a copy of the databases`));
}

before(async () => {
  if (skip) return;
  root = mkdtempSync(join(tmpdir(), "tenant-update-"));
  admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
});

after(async () => {
  if (root) rmSync(root, { recursive: true });
  await drop(created);
  await admin?.end();
});

test("an install updates from the first release and goes back to any release whose tables remain", { skip }, async () => {
  const current = release("current", MIGRATIONS);
  const db = await install();
  assertStarts(release("first", MIGRATIONS.slice(0, 1)), db, "first install");
  await sql(db.frontend, `INSERT INTO "AgentTask" (id, "shortId", title, "updatedAt") VALUES ('t1', 'TASK-1', 'kept', now())`);
  assertStarts(current, db, "update");

  const adding = MIGRATIONS.map((name, index) => ({ name, index })).filter(({ name, index }) => index > 0 && createdTables(name).length);
  const drop = MIGRATIONS.indexOf(GOOGLE_DROP);
  assert.ok(adding.some(({ index }) => index > drop) && adding.some(({ index }) => index <= drop));
  for (const { name, index } of adding) {
    const older = await olderRelease(`before-${name}`, MIGRATIONS.slice(0, index));
    if (index > drop) {
      assertStarts(older, db, `back to before ${name}`);
      continue;
    }
    // Every release before the drop used some of the dropped tables.
    const result = start(older, db);
    assert.equal(result.step, "preflight", `back to before ${name}\n${result.output}`);
    assert.match(result.output, /cannot run on this database.*table KeepTaskImport is gone/);
  }
  assertStarts(current, db, "update again");
  assert.deepEqual(await sql(db.frontend, `SELECT title FROM "AgentTask"`), [{ title: "kept" }]);
});

test("an install that still has the removed Google tables can update", { skip }, async () => {
  const drop = MIGRATIONS.indexOf(GOOGLE_DROP);
  assert.ok(drop > 0);
  const db = await install();
  assertStarts(release("with-google", MIGRATIONS.slice(0, drop)), db, "old install");
  const google = `SELECT to_regclass('public."GoogleTaskLink"') IS NOT NULL AS present`;
  assert.deepEqual(await sql(db.frontend, google), [{ present: true }]);
  assertStarts(release("after-google", MIGRATIONS), db, "update");
  assert.deepEqual(await sql(db.frontend, google), [{ present: false }]);
});

test("going back works after the next release's migration failed or succeeded", { skip }, async () => {
  const current = release("this", MIGRATIONS);
  const next = release("next", MIGRATIONS, `CREATE TABLE "Future" (id text PRIMARY KEY);`);
  const broken = release("broken", MIGRATIONS, `CREATE TABLE "Future" (id text PRIMARY KEY); SELECT 1/0;`);
  const db = await install();
  assertStarts(current, db, "install");

  const failed = start(broken, db);
  assert.equal(failed.ok, false);
  assert.equal(failed.step, "migrate");
  assertStarts(current, db, "back after the failed migration");
  // Prisma may have applied part of it, so a second run must stay refused.
  assertStopsUnfinished(broken, db);

  const updated = await install();
  assertStarts(next, updated, "newer release");
  await sql(updated.frontend, `INSERT INTO "Future" VALUES ('kept')`);
  assertStarts(current, updated, "back after the new table");
  assert.deepEqual(await sql(updated.frontend, `SELECT id FROM "Future"`), [{ id: "kept" }]);

  const removing = release("removing", MIGRATIONS, `CREATE TABLE "Future" (id text PRIMARY KEY); ALTER TABLE "AgentTask" DROP COLUMN "response";`);
  const removed = await install();
  assertStarts(removing, removed, "newer release that drops a column");
  const refused = start(current, removed);
  assert.equal(refused.step, "preflight");
  assert.match(refused.output, /column AgentTask\.response is gone/);
});

test("a release still reports its own failed migration, and unknown tables stay refused", { skip }, async () => {
  const broken = release("own-broken", MIGRATIONS, "SELECT 1/0;");
  const db = await install();
  const failed = start(broken, db);
  assert.equal(failed.ok, false);
  assert.equal(failed.step, "migrate");
  assert.match(failed.output, /division by zero/);
  assertStopsUnfinished(broken, db);

  const other = await install();
  const current = release("strict", MIGRATIONS);
  assertStarts(current, other, "install");
  await sql(other.frontend, "CREATE TABLE stray (id int)");
  const refused = start(current, other);
  assert.equal(refused.step, "preflight");
  assert.match(refused.output, /unmanaged tables \(stray\)/);
});
