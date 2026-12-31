#!/usr/bin/env node
// TASK-4024: the database login house previews use. A preview is a frontend a
// bot can change, so it gets its own login with only the rights listed here,
// never the installation's. bootstrap.sh runs this after the migrations on
// every start; it can run any number of times.
//   DATABASE_URL          the frontend database, as its owner
//   PREVIEW_DATABASE_URL  the same database, with the login to create
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { nodePgConnectionString } from "../server/lib/nodePgUrl.mjs";
import { publicTables, qualifiedName, quoteIdentifier } from "./tenant-db-catalog.mjs";

/** bootstrap.sh prints how to create the login by hand on this exit code. */
export const EXIT_CANNOT_CREATE_LOGIN = 3;
/** The login was refused, but previews may still be connected with it; bootstrap.sh restarts the houses. */
export const EXIT_STILL_CONNECTED = 4;

/**
 * What a preview may do with each table. Every model in schema.prisma must be
 * in exactly one list (tenant-db-preview-role.test.mjs); a table in none of
 * them, such as one a newer release added, stays out of reach.
 */
export const PREVIEW_TABLES = {
  // Sign-in, sessions, tokens, push addresses, voice prints and call reports.
  hidden: [
    "AuthUser", "AuthPersonalToken", "AuthOAuthClient", "AuthOAuthResource", "AuthOAuthClientResource",
    "AuthOAuthRefreshToken", "AuthOAuthAccessToken", "AuthOAuthConsent", "AuthOAuthClientAssertion", "AuthSession",
    "AuthAccount", "AuthVerification", "AuthPasskey", "AuthBootstrap", "BotInspectionSession",
    "WebPushSubscription", "VoiceProfile", "CallLogEntry",
  ],
  // Who is an administrator, commands the main server runs, and records only
  // the main server or llm-bawt writes. AuthSettings holds which ways of
  // signing in are on; their secrets are kept elsewhere.
  read: [
    "DataChange",
    "AuthSettings",
    "NavigationAdmin", "SlashCommand", "RemovedSlashCommand", "AgentConversationIdentity", "AgentTaskSession", "AgentTaskTurn", "Upload",
    "AgentTaskReview", "AgentTaskReviewFinding", "Release", "ReleaseComponent", "TaskRelease", "TrackedRepo",
    "ManagedWorkspace", "HealthCheck", "MonitorHeartbeat", "MonitorState", "MonitorEpisode", "UnraidContainer",
    "UnraidContainerGroup",
  ],
  // What the pages of a preview save.
  write: [
    "UserPreference", "NavConfig", "NavCustomDestination", "NavMenuItem", "NavConfigRevision", "NavShortcut",
    "TtsSetting", "TtsVoice", "BotColorMapping", "AvatarSettings", "AvatarSettingsPreset", "BoneMapping",
    "AvatarAnimation", "AvatarPoseAnimation", "AvatarClipOverride", "AvatarClipTuning", "AvatarMotionDecision",
    "AvatarClipVote", "Feedback", "BotReplyNotification", "AgentProject", "AgentTask", "AgentStep",
    "_TaskDependencies", "AgentActivity", "AgentTaskTextRevision", "AgentInitiativeState", "AgentInitiativeEvent",
  ],
};

/** The menu checks whether a user is an administrator; nothing else of AuthUser is readable. */
export const READABLE_COLUMNS = { AuthUser: ["id", "entityId", "role", "banned"] };

/** A SCRAM verifier, so the password itself never reaches the server's statement log. */
export function scramVerifier(password, salt = randomBytes(16), iterations = 4096) {
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const hmac = (text) => createHmac("sha256", salted).update(text).digest();
  const storedKey = createHash("sha256").update(hmac("Client Key")).digest("base64");
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey}:${hmac("Server Key").toString("base64")}`;
}

class CannotCreateLogin extends Error {}

async function ensureLogin(client, role, password) {
  const { rows } = await client.query(`
    SELECT rolname = current_user OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
      OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid)
      OR EXISTS (SELECT 1 FROM pg_class WHERE relowner = r.oid) AS powerful
    FROM pg_roles r WHERE rolname = $1`, [role]);
  if (rows[0]?.powerful) throw new Error(`the database login ${role} already exists with more rights than a preview may have`);
  // Postgres takes no parameters here. The verifier is base64, "$" and ":" only.
  const statement = `${rows.length ? "ALTER" : "CREATE"} ROLE ${quoteIdentifier(role)} LOGIN PASSWORD '${scramVerifier(password)}'`;
  try {
    await client.query(statement);
  } catch (error) {
    if (error.code !== "42501") throw error;
    // An administrator may have made it by hand; its password is checked below.
    if (!rows.length) throw new CannotCreateLogin(`this database user may not create the login ${role}`);
  }
}

const SYSTEM_SCHEMAS = `n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_(toast|temp)'`;

/**
 * Everything the login can do beyond the lists above, whoever granted it.
 * Postgres adds what PUBLIC may do, which an existing server can have widened;
 * those grants are not ours to take away, so the caller refuses instead.
 */
async function excessRights(client, role) {
  const allowed = [];
  for (const table of PREVIEW_TABLES.read) allowed.push(`${table}.SELECT`);
  for (const table of PREVIEW_TABLES.write) {
    for (const right of ["SELECT", "INSERT", "UPDATE", "DELETE"]) allowed.push(`${table}.${right}`);
  }
  const columns = Object.entries(READABLE_COLUMNS).flatMap(([table, names]) => names.map((name) => `${table}.${name}`));
  const { rows } = await client.query(`
    WITH reachable AS (
      SELECT n.oid, n.nspname FROM pg_namespace n
      WHERE ${SYSTEM_SCHEMAS} AND has_schema_privilege($1, n.oid, 'USAGE')
    ), relations AS (
      SELECT c.oid, c.relkind, n.nspname, c.relname, format('%I.%I', n.nspname, c.relname) AS name,
        EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e') AS extension
      FROM pg_class c JOIN reachable n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    )
    SELECT DISTINCT p.kind || ' on table ' || r.name AS excess
    FROM relations r CROSS JOIN unnest(ARRAY['DELETE', 'TRUNCATE', 'TRIGGER']) AS p(kind)
    WHERE r.relkind <> 'S' AND has_table_privilege($1, r.oid, p.kind)
      AND NOT (r.nspname = 'public' AND r.relname || '.' || p.kind = ANY($2))
    UNION
    SELECT p.kind || ' on table ' || r.name
    FROM relations r JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped
    CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'REFERENCES']) AS p(kind)
    WHERE r.relkind <> 'S' AND has_column_privilege($1, r.oid, a.attnum, p.kind)
      AND NOT (r.nspname = 'public' AND r.relname || '.' || p.kind = ANY($2))
      AND NOT (r.nspname = 'public' AND p.kind = 'SELECT' AND r.relname || '.' || a.attname = ANY($3))
      AND NOT (p.kind = 'SELECT' AND r.extension)
    UNION
    SELECT 'UPDATE on sequence ' || r.name FROM relations r
    WHERE CASE WHEN r.relkind = 'S' THEN has_sequence_privilege($1, r.oid, 'UPDATE') END
    UNION
    SELECT format('CREATE on schema %I', n.nspname) FROM pg_namespace n
    WHERE ${SYSTEM_SCHEMAS} AND has_schema_privilege($1, n.oid, 'CREATE')
    UNION
    SELECT 'EXECUTE on function ' || f.oid::regprocedure FROM pg_proc f JOIN reachable n ON n.oid = f.pronamespace
    WHERE f.prosecdef AND has_function_privilege($1, f.oid, 'EXECUTE')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = f.oid AND d.deptype = 'e')
    UNION
    SELECT format('default %s on new %s made by %I', x.privilege_type,
      CASE d.defaclobjtype WHEN 'S' THEN 'sequences' ELSE 'tables' END, pg_get_userbyid(d.defaclrole))
    FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) x
    WHERE d.defaclobjtype IN ('r', 'S') AND x.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = $1))
    ORDER BY 1`, [role, allowed, columns]);
  return rows.map((row) => row.excess);
}

async function grantRights(client, role) {
  const name = quoteIdentifier(role);
  const present = new Set(await publicTables(client));
  const grant = async (rights, tables) => {
    const live = tables.filter((table) => present.has(table)).map((table) => qualifiedName(table));
    if (live.length) await client.query(`GRANT ${rights} ON ${live.join(", ")} TO ${name}`);
  };
  await client.query("BEGIN");
  try {
    // Never hold up a running frontend for long: the next start tries again.
    await client.query("SET LOCAL lock_timeout = '10s'");
    // From nothing each time, so a right this version dropped goes away.
    await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${name}`);
    await client.query(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${name}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${name}`);
    await grant("SELECT", PREVIEW_TABLES.read);
    await grant("SELECT, INSERT, UPDATE, DELETE", PREVIEW_TABLES.write);
    for (const [table, columns] of Object.entries(READABLE_COLUMNS)) {
      await grant(`SELECT (${columns.map(quoteIdentifier).join(", ")})`, [table]);
    }
    const { rows: sequences } = await client.query(`
      SELECT s.relname AS name FROM pg_class s JOIN pg_namespace n ON n.oid = s.relnamespace
      JOIN pg_depend d ON d.classid = 'pg_class'::regclass AND d.objid = s.oid AND d.deptype IN ('a', 'i')
      JOIN pg_class t ON t.oid = d.refobjid
      WHERE n.nspname = 'public' AND s.relkind = 'S' AND t.relname = ANY($1)`, [PREVIEW_TABLES.write]);
    for (const { name: sequence } of sequences) {
      await client.query(`GRANT USAGE ON SEQUENCE ${qualifiedName(sequence)} TO ${name}`);
    }
    // Installation-wide settings share this table under owners such as
    // "_global" (the update channel, for one). A preview reads them but writes
    // only people's own rows. The table's owner is not bound by row policies.
    if (present.has("UserPreference")) {
      const table = qualifiedName("UserPreference");
      const own = `left("entityId", 1) <> '_'`;
      await client.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
      for (const [policy, rule] of [
        ["read_all", "FOR SELECT USING (true)"],
        ["insert_people", `FOR INSERT WITH CHECK (${own})`],
        ["update_people", `FOR UPDATE USING (${own}) WITH CHECK (${own})`],
        ["delete_people", `FOR DELETE USING (${own})`],
      ]) {
        await client.query(`DROP POLICY IF EXISTS ${policy} ON ${table}`);
        await client.query(`CREATE POLICY ${policy} ON ${table} ${rule}`);
      }
    }
    const excess = await excessRights(client, role);
    if (excess.length) {
      const more = excess.length > 10 ? ` and ${excess.length - 10} more` : "";
      throw new Error(`the login ${role} would also have: ${excess.slice(0, 10).join("; ")}${more}. `
        + `Every login on this database has these; have its administrator REVOKE them FROM PUBLIC`);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

const connect = async (url) => {
  const client = new pg.Client({ connectionString: nodePgConnectionString(url), connectionTimeoutMillis: 10000 });
  await client.connect();
  return client;
};

/**
 * Shut out a login that is not known to be limited, and any preview still
 * using it. The login does it to itself: it may always change its own password
 * and end its own sessions, while the owner may have no say over a login an
 * administrator made by hand. The next good run sets the password again.
 */
async function lockOut(ownerUrl, previewUrl) {
  if (new URL(ownerUrl).username === new URL(previewUrl).username) return;
  let client;
  try {
    client = await connect(previewUrl);
  } catch (error) {
    // 28P01: no such login, or not our password. Nobody can connect with it,
    // but a preview that already had stays connected (see stillConnected).
    if (error.code !== "28P01") console.error(`[tenant-db] could not turn off the preview login: ${error.message}`);
    return;
  }
  try {
    await client.query(`ALTER ROLE CURRENT_USER PASSWORD '${scramVerifier(randomBytes(32).toString("hex"))}'`);
    await client.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = current_user AND pid <> pg_backend_pid()");
  } catch (error) {
    console.error(`[tenant-db] could not turn off the preview login: ${error.message}`);
  } finally {
    await client.end();
  }
}

/** Whether anyone is, or may be, connected with the preview login. Ending a session takes a moment. */
async function stillConnected(ownerUrl, previewUrl) {
  const role = decodeURIComponent(new URL(previewUrl).username);
  if (decodeURIComponent(new URL(ownerUrl).username) === role) return false;
  let owner;
  try {
    owner = await connect(ownerUrl);
    for (let tries = 0; tries < 20; tries += 1) {
      const { rows } = await owner.query("SELECT 1 FROM pg_stat_activity WHERE usename = $1 LIMIT 1", [role]);
      if (!rows.length) return false;
      await new Promise((done) => setTimeout(done, 250));
    }
  } catch (error) {
    console.error(`[tenant-db] could not check who uses the preview login: ${error.message}`);
  } finally {
    await owner?.end();
  }
  return true;
}

export async function setUpPreviewLogin(ownerUrl, previewUrl) {
  const login = new URL(previewUrl);
  const role = decodeURIComponent(login.username);
  const owner = await connect(ownerUrl);
  try {
    await ensureLogin(owner, role, decodeURIComponent(login.password));
    await grantRights(owner, role);
  } finally {
    await owner.end();
  }
  let preview;
  try {
    preview = await connect(previewUrl);
  } catch (error) {
    // 28P01: a login made by hand has another password.
    if (error.code === "28P01") throw new CannotCreateLogin(`the login ${role} has another password`);
    throw error;
  }
  await preview.end();
  console.log(`[tenant-db] house previews use the limited database login ${role}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await setUpPreviewLogin(process.env.DATABASE_URL, process.env.PREVIEW_DATABASE_URL);
  } catch (error) {
    await lockOut(process.env.DATABASE_URL, process.env.PREVIEW_DATABASE_URL);
    console.error(`[tenant-db] preview login: ${error.message}`);
    process.exitCode = error instanceof CannotCreateLogin ? EXIT_CANNOT_CREATE_LOGIN : 1;
    if (await stillConnected(process.env.DATABASE_URL, process.env.PREVIEW_DATABASE_URL)) {
      process.exitCode = EXIT_STILL_CONNECTED;
    }
  }
}
