// Integration tests for the migrate-db inventory against real PostgreSQL.
// Set TENANT_PG_TEST_URL to a superuser URL on a THROWAWAY pgvector cluster
// (e.g. postgresql://postgres@127.0.0.1:<port>/postgres); skipped otherwise.
// Each test creates its own databases and drops them afterwards.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { introspectSchema, pinSearchPath, quoteIdentifier } from "./tenant-db-catalog.mjs";
import { inventory } from "./tenant-db-inventory.mjs";

const ADMIN_URL = process.env.TENANT_PG_TEST_URL;
const skip = ADMIN_URL ? false : "TENANT_PG_TEST_URL not set";
const BASELINE = readFileSync(new URL("../prisma/migrations/20261017_tenant_baseline/migration.sql", import.meta.url), "utf8");
const FRONTEND_DIR = fileURLToPath(new URL("..", import.meta.url));
const created = [];
let admin;

const urlFor = (database) => {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${database}`;
  return url.toString();
};
const config = (database) => ({ connectionString: urlFor(database), database });

async function createDb(label) {
  const name = `inv_${label}_${randomBytes(4).toString("hex")}`;
  await admin.query(`CREATE DATABASE ${quoteIdentifier(name)}`);
  created.push(name);
  return name;
}

async function sql(database, text) {
  const client = new pg.Client({ connectionString: urlFor(database) });
  await client.connect();
  try {
    return await client.query(text);
  } finally {
    await client.end();
  }
}

/** Catalog + data + sequence fingerprint of a database, for "changed nothing". */
async function fingerprint(database) {
  const client = new pg.Client({ connectionString: urlFor(database) });
  await client.connect();
  try {
    const { rows: rels } = await client.query(`
      SELECT n.nspname, c.relname, c.relkind, c.oid::text, c.relfilenode::text FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast') ORDER BY 1, 2`);
    const parts = [JSON.stringify(rels)];
    for (const rel of rels.filter((r) => r.relkind === "r" || r.relkind === "S")) {
      const name = `${quoteIdentifier(rel.nspname)}.${quoteIdentifier(rel.relname)}`;
      const { rows } = await client.query(rel.relkind === "S"
        ? `SELECT last_value::text || '/' || is_called::text AS h FROM ${name}`
        : `SELECT md5(coalesce(string_agg(t::text, ',' ORDER BY t::text), '')) AS h FROM ${name} t`);
      parts.push(`${name}=${rows[0].h}`);
    }
    return parts.join("\n");
  } finally {
    await client.end();
  }
}

async function clusterDatabases() {
  return (await admin.query("SELECT datname FROM pg_database ORDER BY 1")).rows.map((r) => r.datname).join(",");
}

/** An app DB holding llm-bawt-like tables, a vault schema and (optionally) the old frontend tables. */
async function oldMixedDb(label) {
  const db = await createDb(label);
  await sql(db, `
    CREATE TABLE sessions (id serial PRIMARY KEY, note text);
    INSERT INTO sessions (note) VALUES ('kept');
    CREATE SCHEMA vault; CREATE TABLE vault.secrets (name text PRIMARY KEY, value bytea);
    INSERT INTO vault.secrets VALUES ('k', '\\x00ff');`);
  await sql(db, BASELINE);
  await sql(db, `
    INSERT INTO "AgentTask" (id, "shortId", title, "updatedAt") VALUES ('t1', 'TASK-1', 'first', '2026-07-01 12:00:00.123'), ('t2', 'TASK-2', 'second', now());
    INSERT INTO "AgentStep" (id, "taskId", "orderIndex", title, "updatedAt") VALUES ('s1', 't1', 0, 'step', now());
    INSERT INTO "BotReplyNotification" (id, "entityId", "botId", "turnId", title) VALUES ('n1', 'operator', 'caid', 'turn-1', 'hello');
    INSERT INTO "AvatarAnimation" (name, "updatedAt") VALUES ('wave', now()), ('nod', now());`);
  return db;
}

const codes = (report, severity) => report.findings.filter((f) => !severity || f.severity === severity).map((f) => f.code);

before(async () => {
  if (skip) return;
  admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
});

after(async () => {
  if (skip) return;
  for (const name of created) await admin.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(name)} WITH (FORCE)`);
  await admin.end();
});

test("mixed layout from the 10-17 baseline is compatible, and the dry run changes nothing", { skip }, async () => {
  const app = await oldMixedDb("mixed");
  const frontend = `${app}_fe`; // configured but not created yet, as on an old tenant
  const before = [await fingerprint(app), await clusterDatabases()];
  const report = await inventory({ app: config(app), frontend: config(frontend) }, { mode: "local", frontendImage: "img@sha256:x" });
  assert.deepEqual([await fingerprint(app), await clusterDatabases()], before);

  assert.equal(report.layout, "mixed");
  assert.equal(report.source, "app");
  assert.equal(report.frontend.exists, false);
  assert.deepEqual(codes(report, "BLOCKING"), []);
  assert.equal(report.verdict, "compatible");
  const byName = Object.fromEntries(report.tables.map((t) => [t.name, t]));
  assert.equal(byName.sessions.class, "app");
  assert.equal(byName.sessions.rows, null);
  assert.equal(byName.AgentTask.rows, 2);
  assert.equal(byName.AvatarAnimation.class, "moved");
  assert.ok(report.findings.some((f) => f.code === "added-column-constant-default" && f.object === "BotReplyNotification.severity"));
  // The baseline's KeepTaskImport → AgentTask reference belongs to a removed model (TASK-2880).
  assert.ok(report.findings.some((f) => f.code === "historic-foreign-key" && f.severity === "INFO" && f.object === "KeepTaskImport_taskId_fkey"));
  assert.equal(byName.KeepTaskImport.class, "historic");
  assert.deepEqual(report.findings.filter((f) => f.code === "added-table").map((f) => f.object).sort(), [
    "AgentTaskReview", "AgentTaskReviewFinding", "AgentTaskTextRevision", "AuthAccount", "AuthBootstrap",
    "AuthOAuthAccessToken", "AuthOAuthClient", "AuthOAuthClientAssertion", "AuthOAuthClientResource",
    "AuthOAuthConsent", "AuthOAuthRefreshToken", "AuthOAuthResource",
    "AuthPasskey", "AuthPersonalToken", "AuthSession", "AuthSettings", "AuthUser", "AuthVerification",
    "AvatarClipOverride", "AvatarClipTuning", "AvatarClipVote", "AvatarMotionDecision", "AvatarPoseAnimation", "BotInspectionSession", "CallLogEntry", "Feedback",
    "HealthCheck", "ManagedWorkspace",
    "MonitorEpisode", "MonitorHeartbeat", "MonitorState", "Release", "ReleaseComponent", "TaskRelease",
    "VoiceProfile", "WebPushSubscription",
  ]);
  assert.match(report.expectedCatalogSha256, /^[0-9a-f]{64}$/);
  assert.match(report.migrationAuditSha256, /^[0-9a-f]{64}$/);
  assert.equal(report.frontendImage, "img@sha256:x");
  assert.doesNotMatch(JSON.stringify(report), /postgresql:\/\//);
});

test("blocking source problems are each reported, still without changing anything", { skip }, async () => {
  const app = await oldMixedDb("blocked");
  await sql(app, `
    ALTER TABLE "BotReplyNotification" ADD COLUMN legacy text; UPDATE "BotReplyNotification" SET legacy = 'x';
    ALTER TABLE "BotReplyNotification" ADD COLUMN unused text;
    ALTER TABLE "BotReplyNotification" ALTER COLUMN title TYPE varchar(500);
    CREATE TABLE "CameraPreset" (id text); INSERT INTO "CameraPreset" VALUES ('c');
    CREATE TABLE notes (task_id text REFERENCES "AgentTask"(id));
    CREATE VIEW v_tasks AS SELECT id FROM "AgentTask";
    ALTER TABLE "AgentStep" DROP CONSTRAINT "AgentStep_taskId_fkey";
    INSERT INTO "AgentStep" (id, "taskId", "orderIndex", title, "updatedAt") VALUES ('s2', 'missing', 1, 'orphan', now());
    DROP INDEX "AgentTask_shortId_key";
    INSERT INTO "AgentTask" (id, "shortId", title, "updatedAt") VALUES ('t3', 'TASK-1', 'dup', now());`);
  const before = await fingerprint(app);
  const report = await inventory({ app: config(app), frontend: config(`${app}_fe`) });
  assert.equal(await fingerprint(app), before);
  const blocking = codes(report, "BLOCKING");
  for (const code of ["dropped-column-has-data", "type-mismatch", "historic-table-has-data", "cross-boundary-foreign-key",
    "dependent-view", "foreign-key-violation", "unique-violation"]) assert.ok(blocking.includes(code), `${code} in ${blocking}`);
  assert.ok(report.findings.some((f) => f.code === "dropped-column-empty" && f.object === "BotReplyNotification.unused"));
  assert.equal(report.verdict, "blocked");
});

test("a standalone db-push frontend DB is layout db-push; unknown tables with rows block", { skip }, async () => {
  const app = await createDb("pushapp");
  await sql(app, "CREATE TABLE sessions (id int)");
  const frontend = await createDb("pushfe");
  await sql(frontend, BASELINE);
  await sql(frontend, `CREATE TABLE junk (x int); INSERT INTO junk VALUES (1); CREATE TABLE "emptyjunk" (x int);`);
  const report = await inventory({ app: config(app), frontend: config(frontend) });
  assert.equal(report.layout, "db-push");
  assert.equal(report.source, "frontend");
  assert.ok(codes(report, "BLOCKING").includes("unknown-table-has-data"));
  assert.ok(report.findings.some((f) => f.code === "unknown-table-empty" && f.object === "emptyjunk"));
});

test("a frontend DB migrated by prisma is separated: nothing to do", { skip }, async () => {
  const app = await createDb("sepapp");
  const frontend = await createDb("sepfe");
  execFileSync(`${FRONTEND_DIR}node_modules/.bin/prisma`, ["migrate", "deploy"], {
    cwd: FRONTEND_DIR, env: { ...process.env, DATABASE_URL: urlFor(frontend) }, stdio: "ignore",
  });
  const report = await inventory({ app: config(app), frontend: config(frontend) });
  assert.equal(report.layout, "separated");
  assert.equal(report.verdict, "nothing-to-do");
  assert.deepEqual(codes(report), []);
  assert.ok(report.frontend.appliedMigrations.every((m) => m.finished));
});

test("app and frontend URLs that reach the same database are reported, not migrated", { skip }, async () => {
  const app = await oldMixedDb("same");
  const report = await inventory({ app: config(app), frontend: config(app) });
  assert.equal(report.layout, "mixed");
  assert.equal(report.frontend.sameAsApp, true);
  assert.ok(codes(report, "BLOCKING").includes("frontend-url-is-app-db"));
});

test("an install with neither old layout is fresh", { skip }, async () => {
  const app = await createDb("freshapp");
  await sql(app, "CREATE TABLE sessions (id int)");
  const report = await inventory({ app: config(app), frontend: config(`${app}_fe`) });
  assert.equal(report.layout, "fresh");
  assert.equal(report.verdict, "nothing-to-do");
});

test("a role schema earlier in the search_path cannot stand in for the public tables", { skip }, async () => {
  const app = await oldMixedDb("shadow");
  await sql(app, `
    ALTER TABLE "BotReplyNotification" ADD COLUMN legacy text; UPDATE "BotReplyNotification" SET legacy = 'x';
    ALTER TABLE "AgentStep" DROP CONSTRAINT "AgentStep_taskId_fkey";
    INSERT INTO "AgentStep" (id, "taskId", "orderIndex", title, "updatedAt") VALUES ('s9', 'ghost', 9, 'orphan', now());
    CREATE SCHEMA shadow;
    CREATE TABLE shadow."BotReplyNotification" (LIKE public."BotReplyNotification" INCLUDING DEFAULTS);
    CREATE TABLE shadow."AgentStep" (LIKE public."AgentStep" INCLUDING DEFAULTS);
    CREATE TABLE shadow."AgentTask" (LIKE public."AgentTask" INCLUDING DEFAULTS);
    INSERT INTO shadow."AgentTask" (id, "shortId", title, "updatedAt") VALUES ('ghost', 'TASK-9', 'shadow', now());
    CREATE TYPE shadow."TaskStatus" AS ENUM ('X');`);
  await admin.query(`ALTER DATABASE ${quoteIdentifier(app)} SET search_path = shadow, public`);
  const report = await inventory({ app: config(app), frontend: config(`${app}_fe`) });
  const byName = Object.fromEntries(report.tables.map((t) => [t.name, t]));
  assert.equal(byName.AgentTask.rows, 2);
  assert.deepEqual([...new Set(codes(report, "BLOCKING"))].sort(), ["dropped-column-has-data", "foreign-key-violation"]);
  assert.equal(report.verdict, "blocked");
});

test("a failed concurrent unique index enforces nothing: duplicates are still reported", { skip }, async () => {
  const app = await oldMixedDb("invalidix");
  await sql(app, `DROP INDEX "AgentTask_shortId_key";
    INSERT INTO "AgentTask" (id, "shortId", title, "updatedAt") VALUES ('t3', 'TASK-1', 'dup', now());`);
  await assert.rejects(sql(app, `CREATE UNIQUE INDEX CONCURRENTLY "AgentTask_shortId_key" ON "AgentTask" ("shortId")`), /could not create unique index/);
  assert.equal((await sql(app, `SELECT indisvalid FROM pg_index WHERE indexrelid = '"AgentTask_shortId_key"'::regclass`)).rows[0].indisvalid, false);

  const client = new pg.Client({ connectionString: urlFor(app) });
  await client.connect();
  try {
    await pinSearchPath(client);
    const { tables } = await introspectSchema(client);
    assert.ok(!tables.AgentTask.uniqueKeys.some((key) => key.name === "AgentTask_shortId_key"));
  } finally {
    await client.end();
  }
  const report = await inventory({ app: config(app), frontend: config(`${app}_fe`) });
  assert.ok(report.findings.some((f) => f.code === "unique-violation" && f.object === "AgentTask:AgentTask_shortId_key"));
});

test("two primary sessions for one task violate the target's partial unique index", { skip }, async () => {
  const app = await oldMixedDb("primary");
  await sql(app, `
    INSERT INTO "AgentConversationIdentity" ("sessionId", "botId", "userId") VALUES ('c1', 'b', 'u'), ('c2', 'b', 'u'), ('c3', 'b', 'u'), ('c4', 'b', 'u');
    INSERT INTO "AgentTaskSession" (id, "taskId", "sessionId", "botId", "userId", "isPrimary", source) VALUES
      ('s1', 't1', 'c1', 'b', 'u', true, 'DISPATCH'),
      ('s3', 't1', 'c3', 'b', 'u', false, 'CHAT'),
      ('s4', 't2', 'c4', 'b', 'u', true, 'DISPATCH');`);
  const object = "AgentTaskSession:AgentTaskSession_one_primary_per_task";
  const controls = await inventory({ app: config(app), frontend: config(`${app}_fe`) });
  assert.ok(!controls.findings.some((f) => f.object === object), "a non-primary session and another task's primary are allowed");
  assert.equal(controls.verdict, "compatible");

  await sql(app, `DROP INDEX "AgentTaskSession_one_primary_per_task";
    INSERT INTO "AgentTaskSession" (id, "taskId", "sessionId", "botId", "userId", "isPrimary", source) VALUES ('s2', 't1', 'c2', 'b', 'u', true, 'CHAT');`);
  const report = await inventory({ app: config(app), frontend: config(`${app}_fe`) });
  assert.deepEqual(report.findings.filter((f) => f.object === object).map((f) => [f.severity, f.code, f.detail]),
    [["BLOCKING", "unique-violation", "1 duplicate group(s) on (taskId)"]]);
  assert.equal(report.verdict, "blocked");
});

test("a source row the target's CHECK would refuse blocks; rows it allows don't", { skip }, async () => {
  // A db-push source has AuthUser without the CHECK (db push can't create it).
  const app = await oldMixedDb("check");
  await sql(app, `
    CREATE TABLE "AuthUser" (id text PRIMARY KEY, name text NOT NULL, email text NOT NULL, "emailVerified" boolean NOT NULL DEFAULT false,
      image text, "entityId" text NOT NULL, "emailPlaceholder" boolean NOT NULL DEFAULT false, role text, banned boolean DEFAULT false,
      "banReason" text, "banExpires" timestamp(3), "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO "AuthUser" (id, name, email, "emailVerified", "entityId", "emailPlaceholder") VALUES
      ('u1', 'A', 'a@example.test', true, 'a', false), ('u2', 'B', 'b@unclaimed.invalid', false, 'b', true);`);
  const object = "AuthUser:AuthUser_placeholder_unverified";
  const controls = await inventory({ app: config(app), frontend: config(`${app}_fe`) });
  assert.deepEqual(controls.findings.filter((f) => f.object === object), []);

  await sql(app, `UPDATE "AuthUser" SET "emailVerified" = true WHERE id = 'u2'`);
  const report = await inventory({ app: config(app), frontend: config(`${app}_fe`) });
  assert.deepEqual(report.findings.filter((f) => f.object === object).map((f) => [f.severity, f.code]), [["BLOCKING", "check-violation"]]);
  assert.equal(report.verdict, "blocked");
});

for (const [label, ddl] of [["alltables", "FOR ALL TABLES"], ["inschema", "FOR TABLES IN SCHEMA public"]]) {
  test(`a publication ${ddl} covers the moved tables and blocks`, { skip }, async () => {
    const app = await oldMixedDb(label);
    await sql(app, `SET client_min_messages = error; CREATE PUBLICATION p_${label} ${ddl}`);
    const report = await inventory({ app: config(app), frontend: config(`${app}_fe`) });
    assert.ok(report.findings.some((f) => f.severity === "BLOCKING" && f.code === "publication" && f.object === `p_${label}:AgentTask`));
  });
}

test("every inventory connection reads in a REPEATABLE READ READ ONLY transaction", { skip }, async () => {
  const app = await oldMixedDb("readonly");
  const frontend = await createDb("readonlyfe");
  const { query } = pg.Client.prototype;
  const seen = [];
  pg.Client.prototype.query = async function observed(text, ...rest) {
    if (text === "ROLLBACK") {
      const { rows } = await query.call(this, "SELECT current_database() AS db, current_setting('transaction_read_only') AS ro, current_setting('transaction_isolation') AS iso");
      seen.push(rows[0]);
    }
    return query.call(this, text, ...rest);
  };
  try {
    await inventory({ app: config(app), frontend: config(frontend) });
  } finally {
    pg.Client.prototype.query = query;
  }
  assert.deepEqual(seen.map((r) => r.db).sort(), [app, frontend].sort());
  for (const row of seen) assert.deepEqual([row.ro, row.iso], ["on", "repeatable read"]);
});

test("the CLI exits with an error, not a hang, when the frontend connection fails after the app connected", { skip }, async () => {
  const app = await createDb("cliapp");
  const adminUrl = new URL(ADMIN_URL);
  const base = {
    PATH: process.env.PATH, DB_APP_HOST: adminUrl.hostname, DB_APP_PORT: adminUrl.port || "5432",
    DB_APP_USER: decodeURIComponent(adminUrl.username), DB_APP_PASSWORD: decodeURIComponent(adminUrl.password), DB_APP_DATABASE: app,
  };
  const refused = new URL(urlFor(app));
  refused.port = "1";
  const noRole = new URL(urlFor(app));
  noRole.username = "inventory_no_such_role";
  noRole.password = "x";
  for (const frontendUrl of [refused, noRole]) {
    const run = spawnSync(process.execPath, ["scripts/tenant-db-inventory.mjs"], {
      cwd: FRONTEND_DIR, env: { ...base, DATABASE_URL: frontendUrl.toString() }, encoding: "utf8", timeout: 20000,
    });
    assert.equal(run.signal, null, `timed out for ${frontendUrl.port}/${frontendUrl.username}`);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /^\[migrate-db\] /m);
    assert.equal(run.stdout, "");
  }
});
