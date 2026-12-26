// Shared catalog facts for tenant database tooling.
// The tenant preflight (tenant-db-init.mjs) and the migration drift guard
// (check-tenant-migrations.mjs) both read these; keep this the only copy. No database driver import: callers pass a client.
import { readdirSync, readFileSync } from "node:fs";
import { nodePgConnectionString } from "../server/lib/nodePgUrl.mjs";

/** Implicit Prisma join tables that have no `model` block of their own. */
const IMPLICIT_FRONTEND_TABLES = ["_TaskDependencies"];

/** Table names owned by the frontend (Prisma) database, from schema.prisma. */
export function frontendModelTables(schema) {
  return [...schema.matchAll(/^model (\w+) \{/gm)].map((match) => match[1]).concat(IMPLICIT_FRONTEND_TABLES);
}

export const FRONTEND_TABLES = new Set(
  frontendModelTables(readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8")),
);

/**
 * Tables this version runs without. List a table here one release before the
 * migration that drops it: a failed update puts the previous release back, and
 * that one must still start (incompatibleChanges in tenant-db-init.mjs).
 */
export const RETIRED_FRONTEND_TABLES = new Set([
  "AvatarClipVote", // TASK-4053
]);

/**
 * Models that existed in schema.prisma's git history and were later removed.
 * An old tenant may still hold these tables; they are frontend-owned, not app
 * tables. Recompute with:
 *   git log -p -- frontend/prisma/schema.prisma | grep -E '^[-+]model '
 */
export const HISTORIC_FRONTEND_TABLES = new Set([
  ...RETIRED_FRONTEND_TABLES,
  "CameraPreset",
  // TASK-2880: dropped by 20261206_drop_google_tasks_keep_import.
  "GoogleTaskLink", "GoogleTasksConnection", "GoogleTasksSource", "KeepImportSource", "KeepTaskImport",
]);

export const MIGRATIONS_DIR = new URL("../prisma/migrations/", import.meta.url);

/** Committed migration names, in apply order. */
export function migrationNames(dir = MIGRATIONS_DIR) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/**
 * The public-schema catalog a fresh `prisma migrate deploy` produces, generated
 * and checked by check-tenant-migrations.mjs. It ships inside the image next to
 * the migrations it describes (Dockerfile.vite copies prisma/ whole).
 */
export const EXPECTED_CATALOG_FILE = new URL("../prisma/tenant-expected-catalog.json", import.meta.url);

export function readExpectedCatalog(file = EXPECTED_CATALOG_FILE) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Stable JSON text for a catalog (the committed file's exact bytes). */
export function catalogJson(catalog) {
  return `${JSON.stringify(catalog, null, 2)}\n`;
}

/**
 * Catalog text (format_type, pg_get_expr, regclass) depends on which schemas
 * are visible, so every catalog-reading session pins the same search_path:
 * pg_catalog first, then public, and no role schema that could shadow either.
 */
export const CATALOG_SEARCH_PATH = "pg_catalog, public";

export async function pinSearchPath(client) {
  await client.query(`SET search_path TO ${CATALOG_SEARCH_PATH}`);
}

async function assertPinnedSearchPath(client) {
  const { rows } = await client.query("SELECT current_setting('search_path') AS path");
  if (rows[0].path.replace(/\s+/g, "") !== CATALOG_SEARCH_PATH.replace(/\s+/g, "")) {
    throw new Error(`catalog reads need search_path ${CATALOG_SEARCH_PATH} (pinSearchPath), got ${rows[0].path}`);
  }
}

export function quoteIdentifier(value) {
  if (!value || value.includes("\0")) throw new Error("Invalid database identifier");
  return `"${value.replaceAll('"', '""')}"`;
}

/** A schema-qualified relation name; unqualified names follow the session search_path. */
export function qualifiedName(name, schema = "public") {
  return `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;
}

/** Ordinary, partitioned and foreign tables in the public schema. */
export async function publicTables(client) {
  const { rows } = await client.query(`
    SELECT relname FROM pg_class JOIN pg_namespace ON pg_namespace.oid = pg_class.relnamespace
    WHERE nspname = 'public' AND relkind IN ('r', 'p', 'f') ORDER BY relname
  `);
  return rows.map((row) => row.relname);
}

/**
 * Refuse when two clients reach the same database. Advisory locks are scoped by
 * database, so this catches identical destinations even when the two use
 * different hostnames, users or URL spellings. Takes only session locks.
 */
export async function assertDistinctDatabases(appClient, frontendClient) {
  await appClient.query("SELECT pg_advisory_lock(1122, 1)");
  try {
    const result = await frontendClient.query("SELECT pg_try_advisory_lock(1122, 1) AS acquired");
    if (!result.rows[0].acquired) throw new Error("App and frontend resolve to the SAME database. Configure separate databases before bootstrap; nothing was migrated.");
    await frontendClient.query("SELECT pg_advisory_unlock(1122, 1)");
  } finally {
    await appClient.query("SELECT pg_advisory_unlock(1122, 1)");
  }
}

function requiredEnv(env, name) {
  const value = env[name];
  if (!value) throw new Error(`${name} is required for tenant DB tooling`);
  return value;
}

/**
 * App and frontend connection settings from the environment bootstrap.sh
 * passes (DB_APP_* for the app DB, DATABASE_URL for the frontend DB).
 */
export function connectionsFromEnv(env = process.env) {
  const url = new URL(requiredEnv(env, "DATABASE_URL"));
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.pathname.slice(1)) {
    throw new Error("DATABASE_URL must be a PostgreSQL URL with a database name");
  }
  if (url.searchParams.get("schema") && url.searchParams.get("schema") !== "public") {
    throw new Error("Tenant frontend migrations support only the public schema");
  }
  return {
    app: {
      host: requiredEnv(env, "DB_APP_HOST"), port: Number(requiredEnv(env, "DB_APP_PORT")),
      user: requiredEnv(env, "DB_APP_USER"), password: env.DB_APP_PASSWORD ?? "",
      database: requiredEnv(env, "DB_APP_DATABASE"), connectionTimeoutMillis: 10000,
    },
    frontend: {
      connectionString: nodePgConnectionString(url.toString()), database: decodeURIComponent(url.pathname.slice(1)),
      user: decodeURIComponent(url.username), connectionTimeoutMillis: 10000,
    },
  };
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * The parts of one schema's catalog that decide whether rows can move into the
 * migrated frontend schema: columns, unique keys, foreign keys, enums and
 * sequences. Deterministic (sorted), so a fresh migrated DB's result can be
 * committed and compared byte for byte. Unique keys are every valid unique
 * index (a failed CREATE UNIQUE INDEX CONCURRENTLY enforces nothing), partial
 * and expression ones included, with key columns only (no INCLUDE columns).
 * Requires pinSearchPath on the client.
 */
export async function introspectSchema(client, schema = "public") {
  await assertPinnedSearchPath(client);
  const q = async (sql) => (await client.query(sql, [schema])).rows;
  const tables = {};
  const table = (name) => (tables[name] ??= { columns: [], uniqueKeys: [], foreignKeys: [], otherConstraints: [] });
  for (const { name } of await q(`
    SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND c.relname <> '_prisma_migrations' ORDER BY 1`)) table(name);
  for (const row of await q(`
    SELECT c.relname AS "table", a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
           a.attnotnull AS "notNull", pg_get_expr(d.adbin, d.adrelid) AS "default",
           a.attidentity AS identity, a.attgenerated AS generated,
           COALESCE(CASE WHEN t.typtype = 'e' THEN t.typname END, CASE WHEN et.typtype = 'e' THEN et.typname END) AS "enumType",
           t.typcategory = 'A' AS "isArray"
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_type t ON t.oid = a.atttypid LEFT JOIN pg_type et ON et.oid = t.typelem AND t.typcategory = 'A'
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND c.relname <> '_prisma_migrations'
      AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY c.relname, a.attnum`)) {
    const { table: name, ...column } = row;
    table(name).columns.push(column);
  }
  // `plain` means the index is exactly a default btree over its key columns,
  // optionally partial: its definition equals the one rebuilt from those
  // columns and its predicate. Expressions, INCLUDE, collations, opclasses,
  // DESC and NULLS NOT DISTINCT all make it non-plain.
  for (const row of await q(`
    SELECT c.relname AS "table", i.relname AS name, x.indisprimary AS "primary", k.columns,
           pg_get_expr(x.indpred, x.indrelid) AS predicate,
           pg_get_indexdef(x.indexrelid) = format('CREATE UNIQUE INDEX %I ON %I.%I USING btree (%s)', i.relname, n.nspname, c.relname,
             (SELECT string_agg(quote_ident(e.name), ', ' ORDER BY e.ord) FROM json_array_elements_text(k.columns) WITH ORDINALITY e(name, ord)))
             || COALESCE(' WHERE ' || pg_get_expr(x.indpred, x.indrelid), '') AS plain
    FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class c ON c.oid = x.indrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL (SELECT json_agg(a.attname ORDER BY u.ord) AS columns
      FROM unnest(x.indkey::int2[]) WITH ORDINALITY u(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = u.attnum WHERE u.ord <= x.indnkeyatts) k
    WHERE n.nspname = $1 AND x.indisunique AND x.indisvalid
      AND c.relkind IN ('r', 'p') AND c.relname <> '_prisma_migrations'
    ORDER BY 1, 2`)) {
    const { table: name, ...key } = row;
    table(name).uniqueKeys.push({ ...key, plain: Boolean(key.plain), columns: key.columns ?? [] });
  }
  // Constraints other than keys (CHECK, EXCLUDE, constraint triggers). A CHECK
  // carries its expression and the columns it reads, so the planner can count
  // violating rows (TASK-1467); the rest have no data check and block.
  // Primary/unique keys and foreign keys are read above; NOT NULL (contype 'n'
  // on PostgreSQL 17+) is read from the columns.
  for (const row of await q(`
    SELECT c.relname AS "table", con.conname AS name, con.contype AS type, pg_get_constraintdef(con.oid) AS def,
           CASE WHEN con.contype = 'c' THEN pg_get_expr(con.conbin, con.conrelid) END AS expression,
           CASE WHEN con.contype = 'c' THEN COALESCE((SELECT json_agg(a.attname ORDER BY a.attname) FROM unnest(con.conkey) k(attnum)
              JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum), '[]'::json) END AS columns
    FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = $1 AND con.contype NOT IN ('p', 'u', 'f', 'n')
      AND c.relkind IN ('r', 'p') AND c.relname <> '_prisma_migrations'
    ORDER BY 1, 2`)) {
    const { table: name, ...constraint } = row;
    table(name).otherConstraints.push(constraint);
  }
  for (const row of await q(`
    SELECT c.relname AS "table", con.conname AS name, rc.relname AS "refTable", rn.nspname AS "refSchema",
           con.convalidated AS validated, pg_get_constraintdef(con.oid) AS def,
           (SELECT json_agg(a.attname ORDER BY k.ord) FROM unnest(con.conkey) WITH ORDINALITY k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum) AS columns,
           (SELECT json_agg(a.attname ORDER BY k.ord) FROM unnest(con.confkey) WITH ORDINALITY k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum) AS "refColumns"
    FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_class rc ON rc.oid = con.confrelid JOIN pg_namespace rn ON rn.oid = rc.relnamespace
    WHERE n.nspname = $1 AND con.contype = 'f' AND c.relname <> '_prisma_migrations'
    ORDER BY 1, 2`)) {
    const { table: name, ...fk } = row;
    table(name).foreignKeys.push(fk);
  }
  const enums = {};
  for (const { name, labels } of await q(`
    SELECT t.typname AS name, json_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
    FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = $1 GROUP BY 1 ORDER BY 1`)) enums[name] = labels;
  const sequences = {};
  for (const { name, ...sequence } of await q(`
    SELECT s.relname AS name, format_type(q.seqtypid, NULL) AS type, q.seqstart::text AS start,
           q.seqincrement::text AS increment, q.seqmin::text AS min, q.seqmax::text AS max,
           q.seqcache::text AS cache, q.seqcycle AS cycle, ot.relname AS "ownedByTable", oa.attname AS "ownedByColumn"
    FROM pg_sequence q JOIN pg_class s ON s.oid = q.seqrelid JOIN pg_namespace n ON n.oid = s.relnamespace
    LEFT JOIN pg_depend d ON d.classid = 'pg_class'::regclass AND d.objid = s.oid
      AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
    LEFT JOIN pg_class ot ON ot.oid = d.refobjid
    LEFT JOIN pg_attribute oa ON oa.attrelid = d.refobjid AND oa.attnum = d.refobjsubid
    WHERE n.nspname = $1 ORDER BY 1`)) sequences[name] = sequence;
  for (const entry of Object.values(tables)) {
    entry.uniqueKeys.sort(byName);
    entry.foreignKeys.sort(byName);
  }
  return { tables, enums, sequences };
}
