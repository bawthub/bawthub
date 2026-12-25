// What a house preview's database login can and can't do, on real PostgreSQL
// (TASK-4024). Set TENANT_PG_TEST_URL to a superuser URL on a THROWAWAY
// pgvector cluster: the test creates and drops a database and logins on it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { publicTables, qualifiedName, quoteIdentifier } from "./tenant-db-catalog.mjs";
import { EXIT_CANNOT_CREATE_LOGIN, EXIT_STILL_CONNECTED, PREVIEW_TABLES } from "./tenant-db-preview-role.mjs";

const ADMIN_URL = process.env.TENANT_PG_TEST_URL;
const skip = ADMIN_URL ? false : "TENANT_PG_TEST_URL not set";
const FRONTEND_DIR = fileURLToPath(new URL("..", import.meta.url));
const suffix = randomBytes(4).toString("hex");
const database = `preview_web_${suffix}`;
const ownerRole = `preview_owner_${suffix}`;
const role = `${database}_preview`;
const password = "fixture-preview-password-0123456789";
let admin;

function urlFor(user, secret) {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${database}`;
  if (user) Object.assign(url, { username: user, password: secret });
  return url.toString();
}

function run(command, args, env) {
  const result = spawnSync(command, args, { cwd: FRONTEND_DIR, env: { ...process.env, ...env }, encoding: "utf8" });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

const setUp = (owner = urlFor(), secret = password, name = role) => run(process.execPath,
  ["scripts/tenant-db-preview-role.mjs"], { DATABASE_URL: owner, PREVIEW_DATABASE_URL: urlFor(name, secret) });

async function as(url, use) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { return await use(client); } finally { await client.end(); }
}
const asPreview = (use) => as(urlFor(role, password), use);
const denied = (promise) => assert.rejects(promise, { code: "42501" });

before(async () => {
  if (skip) return;
  admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE ROLE ${quoteIdentifier(ownerRole)} LOGIN PASSWORD '${password}'`);
  await admin.query(`CREATE DATABASE ${quoteIdentifier(database)}`);
  const migrated = run("node_modules/.bin/prisma", ["migrate", "deploy"], { DATABASE_URL: urlFor() });
  assert.equal(migrated.status, 0, migrated.output);
  await as(urlFor(), (client) => client.query(`
    INSERT INTO "UserPreference" ("entityId", key, value, "updatedAt") VALUES ('_global', 'updates.channel', '"stable"', now()), ('sam', 'theme', '1', now())`));
});

after(async () => {
  if (skip) return;
  await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(database)}`);
  for (const name of [role, `${role}_x`, ownerRole]) await admin.query(`DROP ROLE IF EXISTS ${quoteIdentifier(name)}`);
  await admin.end();
});

test("the login gets exactly the listed rights, however often it is set up", { skip }, async () => {
  for (const label of ["first", "again"]) {
    const result = setUp();
    assert.equal(result.status, 0, `${label}: ${result.output}`);
    assert.ok(!result.output.includes(password));
  }
  await as(urlFor(), async (client) => {
    for (const table of await publicTables(client)) {
      const { rows: [can] } = await client.query(`SELECT ${["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]
        .map((right) => `has_table_privilege($1, $2, '${right}') AS "${right}"`).join(", ")}`, [role, qualifiedName(table)]);
      const expected = PREVIEW_TABLES.write.includes(table) ? ["SELECT", "INSERT", "UPDATE", "DELETE"]
        : PREVIEW_TABLES.read.includes(table) ? ["SELECT"] : [];
      assert.deepEqual(Object.keys(can).filter((right) => can[right]), expected, table);
    }
  });
});

test("a preview can't read sign-in data, make tables or change installation-wide settings", { skip }, async () => {
  await asPreview(async (client) => {
    await denied(client.query(`SELECT token FROM "AuthSession"`));
    await denied(client.query(`SELECT email FROM "AuthUser"`));
    await client.query(`SELECT id, "entityId", role, banned FROM "AuthUser"`);
    await denied(client.query(`SELECT * FROM "_prisma_migrations"`));
    await denied(client.query(`UPDATE "NavigationAdmin" SET "entityId" = 'sam'`));
    await denied(client.query(`CREATE TABLE mine (id int)`));
    await denied(client.query(`SELECT rolpassword FROM pg_authid`));

    const channel = `SELECT value FROM "UserPreference" WHERE "entityId" = '_global'`;
    assert.equal((await client.query(channel)).rows[0].value, '"stable"');
    assert.equal((await client.query(`UPDATE "UserPreference" SET value = '"beta"' WHERE "entityId" = '_global'`)).rowCount, 0);
    assert.equal((await client.query(`DELETE FROM "UserPreference" WHERE "entityId" = '_global'`)).rowCount, 0);
    await denied(client.query(`UPDATE "UserPreference" SET "entityId" = '_global' WHERE "entityId" = 'sam'`));
    await denied(client.query(`INSERT INTO "UserPreference" ("entityId", key, value, "updatedAt") VALUES ('_global', 'k', '1', now())`));
    assert.equal((await client.query(channel)).rows[0].value, '"stable"');
  });
});

test("a preview saves what its pages save, and the owner is not limited", { skip }, async () => {
  await asPreview(async (client) => {
    assert.equal((await client.query(`UPDATE "UserPreference" SET value = '2' WHERE "entityId" = 'sam'`)).rowCount, 1);
    await client.query(`INSERT INTO "AgentTask" (id, "shortId", title, "updatedAt") VALUES ('t1', 'TASK-1', 'from a preview', now())`);
    await client.query(`DELETE FROM "AgentTask" WHERE id = 't1'`);
    await client.query(`SELECT nextval('"AvatarAnimation_id_seq"')`);
  });
  await as(urlFor(), async (client) => {
    assert.equal((await client.query(`UPDATE "UserPreference" SET value = '"beta"' WHERE "entityId" = '_global'`)).rowCount, 1);
  });
});

test("a changed password and a right that was added by hand are put right", { skip }, async () => {
  await as(urlFor(), async (client) => {
    await client.query(`GRANT SELECT ON "AuthSession" TO ${quoteIdentifier(role)}`);
    await client.query(`ALTER ROLE ${quoteIdentifier(role)} PASSWORD 'another'`);
  });
  assert.equal(setUp().status, 0);
  await asPreview((client) => denied(client.query(`SELECT 1 FROM "AuthSession"`)));
});

test("rights every login has are found, and the preview login is turned off until they are gone", { skip }, async () => {
  const sql = (text) => as(urlFor(), (client) => client.query(text));
  for (const [give, take, said] of [
    [`GRANT UPDATE ON "AuthSession" TO PUBLIC`, `REVOKE UPDATE ON "AuthSession" FROM PUBLIC`, /UPDATE on table public\."AuthSession"/],
    [`GRANT SELECT (email) ON "AuthUser" TO PUBLIC`, `REVOKE SELECT (email) ON "AuthUser" FROM PUBLIC`, /SELECT on table public\."AuthUser"/],
    [`GRANT DELETE ON "NavigationAdmin" TO PUBLIC`, `REVOKE DELETE ON "NavigationAdmin" FROM PUBLIC`, /DELETE on table public\."NavigationAdmin"/],
    ["ALTER DEFAULT PRIVILEGES GRANT INSERT ON TABLES TO PUBLIC", "ALTER DEFAULT PRIVILEGES REVOKE INSERT ON TABLES FROM PUBLIC", /default INSERT on new tables/],
    ["GRANT CREATE ON SCHEMA public TO PUBLIC", "REVOKE CREATE ON SCHEMA public FROM PUBLIC", /CREATE on schema public/],
    [`GRANT ALL ON SEQUENCE "AvatarAnimation_id_seq" TO PUBLIC`, `REVOKE ALL ON SEQUENCE "AvatarAnimation_id_seq" FROM PUBLIC`, /UPDATE on sequence/],
    [`CREATE SCHEMA other; GRANT USAGE ON SCHEMA other TO PUBLIC; CREATE TABLE other.t (id int); GRANT INSERT ON other.t TO PUBLIC`,
      "DROP SCHEMA other CASCADE", /INSERT on table other\.t/],
    ["CREATE FUNCTION leak() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'", "DROP FUNCTION leak()", /EXECUTE on function leak/],
  ]) {
    await sql(give);
    const refused = setUp();
    assert.equal(refused.status, 1, give);
    assert.match(refused.output, said);
    await assert.rejects(asPreview((client) => client.query("SELECT 1")), { code: "28P01" }, give);
    await sql(take);
    const allowed = setUp();
    assert.equal(allowed.status, 0, allowed.output);
    await asPreview((client) => client.query("SELECT 1"));
  }
});

test("an owner that may not create logins says so, and uses one made by hand", { skip }, async () => {
  await as(urlFor(), (client) => client.query(`
    DO $$ DECLARE t text; BEGIN
      FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP EXECUTE format('ALTER TABLE public.%I OWNER TO ${ownerRole}', t); END LOOP;
    END $$; ALTER SCHEMA public OWNER TO ${ownerRole}`));
  const limited = () => setUp(urlFor(ownerRole, password), password, `${role}_x`);
  assert.equal(limited().status, EXIT_CANNOT_CREATE_LOGIN);
  await admin.query(`CREATE ROLE ${quoteIdentifier(`${role}_x`)} LOGIN PASSWORD 'wrong'`);
  assert.equal(limited().status, EXIT_CANNOT_CREATE_LOGIN);
  await admin.query(`ALTER ROLE ${quoteIdentifier(`${role}_x`)} PASSWORD '${password}'`);
  const result = limited();
  assert.equal(result.status, 0, result.output);
  // Its owner can't turn this login off, and a preview is connected.
  const running = new pg.Client({ connectionString: urlFor(`${role}_x`, password) });
  running.on("error", () => {});
  await running.connect();
  await as(urlFor(), (client) => client.query(`GRANT UPDATE ON "AuthSession" TO PUBLIC`));
  assert.equal(limited().status, 1);
  await assert.rejects(running.query("SELECT 1"));
  await assert.rejects(as(urlFor(`${role}_x`, password), (client) => client.query("SELECT 1")), { code: "28P01" });
  await as(urlFor(), (client) => client.query(`REVOKE UPDATE ON "AuthSession" FROM PUBLIC`));
  assert.equal(limited().status, EXIT_CANNOT_CREATE_LOGIN, "an administrator sets the password again");
  await as(urlFor(), (client) => client.query(`REASSIGN OWNED BY ${ownerRole} TO CURRENT_USER; DROP OWNED BY ${quoteIdentifier(`${role}_x`)}; DROP OWNED BY ${quoteIdentifier(role)}`));
});

test("a refused login whose password was changed by hand reports previews still connected", { skip }, async () => {
  const byHand = `${role}_x`;
  await admin.query(`DROP ROLE IF EXISTS ${quoteIdentifier(byHand)}`);
  await admin.query(`CREATE ROLE ${quoteIdentifier(byHand)} LOGIN PASSWORD '${password}'`);
  const connected = new pg.Client({ connectionString: urlFor(byHand, password) });
  await connected.connect();
  try {
    await admin.query(`ALTER ROLE ${quoteIdentifier(byHand)} CREATEDB PASSWORD 'changed-by-hand'`);
    const result = setUp(urlFor(), password, byHand);
    assert.equal(result.status, EXIT_STILL_CONNECTED, result.output);
    assert.match(result.output, /more rights than a preview may have/);
  } finally {
    await connected.end();
  }
  assert.equal(setUp(urlFor(), password, byHand).status, 1);
});

test("a login with more rights than a preview may have is refused", { skip }, async () => {
  await admin.query(`ALTER ROLE ${quoteIdentifier(role)} CREATEDB`);
  const result = setUp();
  assert.equal(result.status, 1);
  assert.match(result.output, /more rights than a preview may have/);
  assert.equal(setUp(urlFor(), new URL(ADMIN_URL).password, decodeURIComponent(new URL(ADMIN_URL).username)).status, 1);
});
