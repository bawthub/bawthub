#!/usr/bin/env node
// TASK-1127: read-only inventory of a tenant's databases for `bootstrap.sh migrate-db`.
//
// Reports the layout (mixed app+frontend DB, standalone db-push frontend DB,
// already separated, or fresh), classifies every source table, and checks the
// source against the catalog a fresh `prisma migrate deploy` produces (the
// tenant-expected-catalog.json baked into this image). It changes nothing: all
// data reads run in REPEATABLE READ READ ONLY transactions, and the only other
// statements are a session-level SET search_path and the session advisory
// locks the preflight also takes. The cutover itself is TASK-1289 and is not
// implemented here.
//
// Output: the JSON report on stdout, a human summary on stderr. No credentials
// appear in either.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import {
  FRONTEND_TABLES, HISTORIC_FRONTEND_TABLES, assertDistinctDatabases, connectionsFromEnv,
  introspectSchema, migrationNames, migrationSha256, pinSearchPath, publicTables, qualifiedName, quoteIdentifier,
  readExpectedCatalog, readMigrationAudit, COPY_SAFE_CLASSES,
} from "./tenant-db-catalog.mjs";

export const REPORT_VERSION = 1;

/**
 * Copy safety rests on every image migration being audited `schema-additive`
 * or `table-removal` with the exact migration.sql bytes it was audited at (design r3).
 */
export function auditFindings(migrations, audit) {
  const findings = [];
  for (const { name, sha256 } of migrations) {
    const entry = audit[name];
    if (!entry) findings.push(finding("BLOCKING", "unaudited-migration", name, "migration has no copy-safety audit entry"));
    else if (entry.sha256 !== sha256) findings.push(finding("BLOCKING", "migration-audit-mismatch", name, "migration.sql differs from the audited bytes"));
    else if (!COPY_SAFE_CLASSES.has(entry.class)) {
      findings.push(finding("BLOCKING", "transforming-migration", name, `audited as ${entry.class}; copying old rows would skip its data transform`));
    }
  }
  return findings;
}

// ── Pure planning ───────────────────────────────────────────────────────────

/** Which old layout the tenant is in, from the public tables of both DBs. */
export function detectLayout({ appTables, frontendExists, frontendTables, sameDatabase }) {
  const isFrontend = (name) => FRONTEND_TABLES.has(name) || HISTORIC_FRONTEND_TABLES.has(name);
  if (sameDatabase || appTables.some(isFrontend)) return { layout: "mixed", source: "app" };
  if (frontendExists && frontendTables.length) {
    return frontendTables.includes("_prisma_migrations")
      ? { layout: "separated", source: null }
      : { layout: "db-push", source: "frontend" };
  }
  return { layout: "fresh", source: null };
}

/**
 * Classify each source table: `moved` (in the migrated schema), `historic`
 * (a removed frontend model), `app` (layout mixed: llm-bawt's, left alone) or
 * `unknown` (layout db-push: would not reach the new DB).
 */
export function classifyTables(sourceTables, expectedTables, layout) {
  return sourceTables.map((name) => {
    if (expectedTables.has(name)) return { name, class: "moved" };
    if (HISTORIC_FRONTEND_TABLES.has(name)) return { name, class: "historic" };
    return { name, class: layout === "mixed" ? "app" : "unknown" };
  });
}

const finding = (severity, code, object, detail) => ({ severity, code, object, detail });
const CONSTANT_DEFAULT = /^(?:'(?:[^']|'')*'(?:::[\w". ]+(?:\[\])?)?|-?\d+(?:\.\d+)?|true|false|NULL)$/;

/** True when a column default is a literal (the same value on every copied row). */
export function isConstantDefault(expression) {
  return expression != null && CONSTANT_DEFAULT.test(expression.trim());
}

/**
 * Compare one moved table's source catalog against the expected one. Returns
 * catalog-only findings plus the data checks whose counts decide the rest.
 *
 * Unique keys and foreign keys are always checked against the rows, even when
 * the source declares a matching constraint: a constraint describes future
 * writes, not the present rows (an invalid index, a non-default opclass, or
 * rows loaded with session_replication_role = replica can all disagree).
 */
export function planTable(name, source, expected, catalogs) {
  const findings = [];
  const checks = [];
  const sourceColumns = new Map(source.columns.map((column) => [column.name, column]));
  const expectedColumns = new Map(expected.columns.map((column) => [column.name, column]));

  for (const column of source.columns) {
    if (!expectedColumns.has(column.name)) {
      checks.push({ kind: "nonNull", table: name, column: column.name, object: `${name}.${column.name}` });
    }
  }
  for (const target of expected.columns) {
    const object = `${name}.${target.name}`;
    const column = sourceColumns.get(target.name);
    if (!column) {
      if (target.identity || target.generated || (target.default != null && !isConstantDefault(target.default))) {
        // Design r3: refused in v1 unless an audited exception names the column
        // and its verification. None exist; one is added by a reviewed change.
        findings.push(finding("BLOCKING", "added-column-computed-default", object,
          `new column computed per row (${target.identity ? "identity" : target.generated ? "generated" : `DEFAULT ${target.default}`}); copied rows would get values the old rows never had`));
      } else if (target.default != null) {
        findings.push(finding("INFO", "added-column-constant-default", object, `new column; copied rows get DEFAULT ${target.default}`));
      } else if (target.notNull) {
        checks.push({ kind: "rowsForRequiredColumn", table: name, object });
      } else {
        findings.push(finding("INFO", "added-column-null", object, "new nullable column; copied rows get NULL"));
      }
      continue;
    }
    if ((column.identity || "") !== (target.identity || "") || (column.generated || "") !== (target.generated || "")) {
      findings.push(finding("BLOCKING", "column-kind-mismatch", object,
        `identity/generated differs (source ${column.identity || "-"}/${column.generated || "-"}, target ${target.identity || "-"}/${target.generated || "-"})`));
    }
    if (column.type !== target.type) {
      findings.push(finding("BLOCKING", "type-mismatch", object, `source ${column.type}, target ${target.type}`));
    } else if (target.enumType) {
      const sourceLabels = catalogs.source.enums[column.enumType] ?? [];
      const targetLabels = new Set(catalogs.expected.enums[target.enumType] ?? []);
      const extra = sourceLabels.filter((label) => !targetLabels.has(label));
      if (extra.length) {
        checks.push({ kind: "enumLabels", table: name, column: target.name, isArray: target.isArray, labels: extra, object });
      }
    }
    if (target.notNull && !column.notNull) {
      checks.push({ kind: "nulls", table: name, column: target.name, object });
    }
  }

  // A target CHECK over columns the source has is counted against the rows
  // (NOT (expr) skips NULL results, as the CHECK does). One reading a new
  // column fails closed: the copied value is a default or NULL, and the
  // inventory doesn't evaluate the expression on it, unless every new column
  // is nullable with no default: then each copied row has NULL there, and the
  // check runs with NULL projected for it. Target invariants the planner has
  // no data check for also fail closed.
  for (const constraint of expected.otherConstraints) {
    const object = `${name}:${constraint.name}`;
    if (constraint.type === "c" && constraint.expression && Array.isArray(constraint.columns)) {
      const absent = constraint.columns.filter((column) => !sourceColumns.has(column)).map((column) => expectedColumns.get(column));
      const copiedAsNull = (t) => t && !t.notNull && t.default == null && !t.identity && !t.generated;
      if (absent.every(copiedAsNull)) {
        const nullColumns = absent.map((t) => ({ name: t.name, type: t.type }));
        checks.push({ kind: "checkViolations", table: name, predicate: constraint.expression, object, ...(nullColumns.length ? { nullColumns } : {}) });
      } else {
        findings.push(finding("BLOCKING", "added-column-in-check", object,
          `CHECK uses new column(s) ${absent.filter((t) => !copiedAsNull(t)).map((t) => t?.name ?? "?").join(", ")} whose copied values the inventory cannot check`));
      }
      continue;
    }
    findings.push(finding("BLOCKING", "unsupported-target-constraint", object,
      `no inventory check for constraint type ${constraint.type}: ${constraint.def}`));
  }
  // A key column absent from the source is NULL on every copied row only when
  // it is nullable with no default; NULLs never conflict (NULLS DISTINCT,
  // MATCH SIMPLE), so the key is satisfied. Any other added key column fails
  // closed rather than guessing what the copied value would collide with.
  const absentKeyColumns = (columns, object) => {
    const absent = columns.filter((column) => !sourceColumns.has(column)).map((column) => expectedColumns.get(column));
    if (absent.some((t) => !t.notNull && t.default == null && !t.identity && !t.generated)) return "satisfied";
    if (absent.length) {
      findings.push(finding("BLOCKING", "added-column-in-key", object,
        `key uses new column(s) ${absent.map((t) => t.name).join(", ")} whose copied values the inventory cannot check`));
      return "blocked";
    }
    return "check";
  };
  for (const key of expected.uniqueKeys) {
    const object = `${name}:${key.name}`;
    if (!key.plain) {
      findings.push(finding("BLOCKING", "unsupported-target-unique", object, "target unique index is not a plain btree over columns (expression, INCLUDE, collation, opclass or NULLS NOT DISTINCT)"));
      continue;
    }
    if (absentKeyColumns(key.columns, object) !== "check") continue;
    checks.push({ kind: "duplicates", table: name, columns: key.columns, predicate: key.predicate ?? null, object });
  }
  for (const fk of expected.foreignKeys) {
    const object = `${name}:${fk.name}`;
    if (/\bMATCH (?:FULL|PARTIAL)\b/.test(fk.def)) {
      findings.push(finding("BLOCKING", "unsupported-target-constraint", object, `no inventory check for ${fk.def}`));
      continue;
    }
    if (absentKeyColumns(fk.columns, object) !== "check") continue;
    const parent = catalogs.source.tables[fk.refTable];
    const parentHasColumns = parent && fk.refColumns.every((column) => parent.columns.some((c) => c.name === column));
    checks.push({ kind: "orphans", table: name, columns: fk.columns, refTable: fk.refTable,
      refColumns: fk.refColumns, parentPresent: Boolean(parentHasColumns), object });
  }
  return { findings, checks };
}

const SEQUENCE_FIELDS = ["type", "start", "increment", "min", "max", "cache", "cycle"];

/** Each target sequence owned by a moved table needs an identical source sequence. */
export function planSequences(movedTables, catalogs) {
  const findings = [];
  const checks = [];
  const moved = new Set(movedTables);
  const sourceByOwner = new Map(Object.entries(catalogs.source.sequences)
    .filter(([, sequence]) => sequence.ownedByTable)
    .map(([sequenceName, sequence]) => [`${sequence.ownedByTable}.${sequence.ownedByColumn}`, { sequenceName, ...sequence }]));
  for (const [targetName, target] of Object.entries(catalogs.expected.sequences)) {
    if (!moved.has(target.ownedByTable)) continue;
    const owner = `${target.ownedByTable}.${target.ownedByColumn}`;
    const source = sourceByOwner.get(owner);
    if (!source) {
      findings.push(finding("BLOCKING", "sequence-unmapped", owner, `target sequence ${targetName} has no source sequence owned by ${owner}`));
      continue;
    }
    const differing = SEQUENCE_FIELDS.filter((field) => String(source[field]) !== String(target[field]));
    if (differing.length) {
      findings.push(finding("BLOCKING", "sequence-definition", owner,
        differing.map((field) => `${field}: source ${source[field]}, target ${target[field]}`).join("; ")));
    } else {
      checks.push({ kind: "sequenceRange", sequence: source.sequenceName, min: target.min, max: target.max, object: owner });
    }
  }
  return { findings, checks };
}

/** Turn one data check's result into a finding. */
export function evaluateCheck(check, result) {
  if (result.error) return finding("BLOCKING", "check-failed", check.object, `${check.kind} check failed: ${result.error}`);
  const n = Number(result.count ?? 0);
  switch (check.kind) {
    case "nonNull":
      return n ? finding("BLOCKING", "dropped-column-has-data", check.object, `${n} row(s) hold a value in a column the migrated schema no longer has`)
        : finding("INFO", "dropped-column-empty", check.object, "column is not in the migrated schema and is NULL on every row");
    case "rowsForRequiredColumn":
      return n ? finding("BLOCKING", "added-column-no-default", check.object, `NOT NULL new column without a default, and the table has ${n} row(s)`)
        : finding("INFO", "added-column-no-default-empty-table", check.object, "NOT NULL new column without a default; the table is empty");
    case "nulls":
      return n ? finding("BLOCKING", "null-into-not-null", check.object, `${n} NULL value(s) in a column that is NOT NULL in the migrated schema`) : null;
    case "enumLabels":
      return n ? finding("BLOCKING", "enum-label-missing", check.object, `${n} row(s) use label(s) the migrated enum lacks: ${check.labels.join(", ")}`)
        : finding("INFO", "enum-label-unused", check.object, `source enum has unused extra label(s): ${check.labels.join(", ")}`);
    case "duplicates":
      return n ? finding("BLOCKING", "unique-violation", check.object, `${n} duplicate group(s) on (${check.columns.join(", ")})`) : null;
    case "orphans":
      return n ? finding("BLOCKING", "foreign-key-violation", check.object, `${n} row(s) reference a missing ${check.refTable}`) : null;
    case "checkViolations":
      return n ? finding("BLOCKING", "check-violation", check.object, `${n} row(s) violate CHECK (${check.predicate})`) : null;
    case "sequenceRange": {
      const value = BigInt(result.lastValue);
      return value < BigInt(check.min) || value > BigInt(check.max)
        ? finding("BLOCKING", "sequence-out-of-range", check.object, `last_value ${result.lastValue} outside [${check.min}, ${check.max}]`) : null;
    }
    default:
      throw new Error(`unknown check kind ${check.kind}`);
  }
}

/**
 * SQL for one data check against the source; identifiers quoted, values bound.
 * Every relation is public-qualified, matching what introspectSchema read: a
 * role schema earlier in the search_path must not stand in for it.
 */
export function checkSql(check) {
  if (check.kind === "sequenceRange") {
    return { text: `SELECT last_value::text AS "lastValue" FROM ${qualifiedName(check.sequence)}` };
  }
  const t = qualifiedName(check.table);
  const notNull = (alias, columns) => columns.map((column) => `${alias}.${quoteIdentifier(column)} IS NOT NULL`).join(" AND ");
  switch (check.kind) {
    case "nonNull":
      return { text: `SELECT count(*)::text AS count FROM ${t} WHERE ${quoteIdentifier(check.column)} IS NOT NULL` };
    case "rowsForRequiredColumn":
      return { text: `SELECT count(*)::text AS count FROM ${t}` };
    case "nulls":
      return { text: `SELECT count(*)::text AS count FROM ${t} WHERE ${quoteIdentifier(check.column)} IS NULL` };
    case "enumLabels": {
      const c = quoteIdentifier(check.column);
      const predicate = check.isArray
        ? `EXISTS (SELECT 1 FROM unnest(${c}) v WHERE v::text = ANY($1::text[]))`
        : `${c}::text = ANY($1::text[])`;
      return { text: `SELECT count(*)::text AS count FROM ${t} WHERE ${predicate}`, values: [check.labels] };
    }
    case "duplicates": {
      const columns = check.columns.map(quoteIdentifier).join(", ");
      // A partial index's predicate comes from the baked expected catalog (not
      // from the tenant DB) and its column references resolve to the source rows.
      const partial = check.predicate ? ` AND (${check.predicate})` : "";
      return { text: `SELECT count(*)::text AS count FROM (SELECT 1 FROM ${t} s WHERE ${notNull("s", check.columns)}${partial} GROUP BY ${columns} HAVING count(*) > 1) d` };
    }
    case "checkViolations":
      // Like a partial index predicate, the expression comes from the baked
      // expected catalog and its column references resolve to the source rows,
      // plus NULL for each new nullable column a copied row will have.
      if (check.nullColumns?.length) {
        const nulls = check.nullColumns.map((c) => `NULL::${c.type} AS ${quoteIdentifier(c.name)}`).join(", ");
        return { text: `SELECT count(*)::text AS count FROM (SELECT r.*, ${nulls} FROM ${t} r) s WHERE NOT (${check.predicate})` };
      }
      return { text: `SELECT count(*)::text AS count FROM ${t} s WHERE NOT (${check.predicate})` };
    case "orphans": {
      if (!check.parentPresent) return { text: `SELECT count(*)::text AS count FROM ${t} c WHERE ${notNull("c", check.columns)}` };
      const join = check.columns.map((column, i) => `p.${quoteIdentifier(check.refColumns[i])} = c.${quoteIdentifier(column)}`).join(" AND ");
      return { text: `SELECT count(*)::text AS count FROM ${t} c WHERE ${notNull("c", check.columns)} AND NOT EXISTS (SELECT 1 FROM ${qualifiedName(check.refTable)} p WHERE ${join})` };
    }
    default:
      throw new Error(`unknown check kind ${check.kind}`);
  }
}

/** Overall verdict for the report. */
export function verdictFor(layout, findings) {
  if (layout === "fresh" || layout === "separated") return "nothing-to-do";
  return findings.some((f) => f.severity === "BLOCKING") ? "blocked" : "compatible";
}

// ── Database reads ──────────────────────────────────────────────────────────

/** Objects outside the copied rows that tie the moved tables to anything else. */
async function dependencyFindings(client, movedTables, layout) {
  const findings = [];
  const moved = movedTables;
  const rows = async (sql) => (await client.query(sql, [moved])).rows;
  const movedOids = `(SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]))`;
  for (const r of (await client.query(`
    SELECT con.conname, cn.nspname || '.' || c.relname AS child, rn.nspname || '.' || rc.relname AS parent,
      cn.nspname = 'public' AND c.relname = ANY($2::text[]) AS historic
    FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace cn ON cn.oid = c.relnamespace
    JOIN pg_class rc ON rc.oid = con.confrelid JOIN pg_namespace rn ON rn.oid = rc.relnamespace
    WHERE con.contype = 'f' AND ((con.conrelid IN ${movedOids}) <> (con.confrelid IN ${movedOids}))`, [moved, [...HISTORIC_FRONTEND_TABLES]])).rows) {
    // A removed model's table is dropped by its own migration, not copied, so
    // its old reference into a moved table holds nothing across the boundary.
    if (r.historic) findings.push(finding("INFO", "historic-foreign-key", r.conname, `${r.child} → ${r.parent} belongs to a removed model`));
    else findings.push(finding("BLOCKING", "cross-boundary-foreign-key", r.conname, `${r.child} → ${r.parent} crosses the moved/not-moved boundary`));
  }
  for (const r of await rows(`
    SELECT DISTINCT vn.nspname || '.' || v.relname AS view, v.relkind, t.relname AS "table"
    FROM pg_depend d JOIN pg_rewrite w ON w.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
    JOIN pg_class v ON v.oid = w.ev_class JOIN pg_namespace vn ON vn.oid = v.relnamespace
    JOIN pg_class t ON t.oid = d.refobjid
    WHERE d.refclassid = 'pg_class'::regclass AND d.refobjid IN ${movedOids} AND v.oid <> d.refobjid`)) {
    findings.push(finding("BLOCKING", "dependent-view", r.view, `${r.relkind === "m" ? "materialized view" : "view"} depends on ${r.table}`));
  }
  for (const r of await rows(`
    SELECT g.tgname, c.relname FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid
    WHERE NOT g.tgisinternal AND g.tgrelid IN ${movedOids}`)) {
    findings.push(finding("BLOCKING", "trigger", `${r.relname}:${r.tgname}`, "user trigger on a moved table (the migrated schema has none)"));
  }
  for (const r of await rows(`
    SELECT w.rulename, c.relname FROM pg_rewrite w JOIN pg_class c ON c.oid = w.ev_class
    WHERE w.rulename <> '_RETURN' AND w.ev_class IN ${movedOids}`)) {
    findings.push(finding("BLOCKING", "rule", `${r.relname}:${r.rulename}`, "rewrite rule on a moved table"));
  }
  for (const r of await rows(`
    SELECT c.relname, c.relrowsecurity, (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
    FROM pg_class c WHERE c.oid IN ${movedOids} AND (c.relrowsecurity OR EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid))`)) {
    findings.push(finding("BLOCKING", "row-security", r.relname, `row-level security ${r.relrowsecurity ? "enabled" : "disabled"}, ${r.policies} polic(ies)`));
  }
  for (const r of await rows(`
    SELECT p.relname AS parent, c.relname AS child FROM pg_inherits i
    JOIN pg_class p ON p.oid = i.inhparent JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent IN ${movedOids} OR i.inhrelid IN ${movedOids}`)) {
    findings.push(finding("BLOCKING", "inheritance", `${r.child}→${r.parent}`, "table inheritance or partitioning involves a moved table"));
  }
  // pg_publication_tables expands FOR ALL TABLES and FOR TABLES IN SCHEMA
  // membership; pg_publication_rel alone holds only FOR TABLE entries.
  for (const r of await rows(`
    SELECT DISTINCT pubname, tablename FROM pg_publication_tables
    WHERE schemaname = 'public' AND tablename = ANY($1::text[])`)) {
    findings.push(finding("BLOCKING", "publication", `${r.pubname}:${r.tablename}`, "moved table is in a logical-replication publication"));
  }
  for (const r of await rows(`
    SELECT DISTINCT s.relname AS sequence, dc.relname AS "user", oc.relname AS owner
    FROM pg_depend d JOIN pg_attrdef ad ON ad.oid = d.objid AND d.classid = 'pg_attrdef'::regclass
    JOIN pg_class s ON s.oid = d.refobjid AND d.refclassid = 'pg_class'::regclass AND s.relkind = 'S'
    JOIN pg_class dc ON dc.oid = ad.adrelid
    LEFT JOIN pg_depend od ON od.classid = 'pg_class'::regclass AND od.objid = s.oid AND od.deptype IN ('a', 'i') AND od.refclassid = 'pg_class'::regclass
    LEFT JOIN pg_class oc ON oc.oid = od.refobjid
    WHERE (ad.adrelid IN ${movedOids}) <> (COALESCE(od.refobjid IN ${movedOids}, false))`)) {
    findings.push(finding("BLOCKING", "shared-sequence", r.sequence, `used by ${r.user}, owned by ${r.owner ?? "no table"}; crosses the moved/not-moved boundary`));
  }
  if (layout === "mixed") {
    for (const r of await rows(`
      SELECT DISTINCT t.typname, oc.relname AS "user"
      FROM pg_attribute a JOIN pg_class oc ON oc.oid = a.attrelid JOIN pg_type t ON t.oid = a.atttypid OR t.typarray = a.atttypid
      WHERE t.typtype = 'e' AND a.attnum > 0 AND NOT a.attisdropped AND oc.relkind IN ('r', 'p', 'v', 'm')
        AND oc.oid NOT IN ${movedOids}
        AND t.oid IN (SELECT t2.oid FROM pg_attribute a2 JOIN pg_type t2 ON t2.oid = a2.atttypid OR t2.typarray = a2.atttypid
                      WHERE a2.attrelid IN ${movedOids} AND t2.typtype = 'e')`)) {
      findings.push(finding("INFO", "shared-enum", r.typname, `also used by non-moved ${r.user}; it is recreated in the new DB, not moved`));
    }
  }
  if (layout === "db-push") {
    for (const r of (await client.query(`
      SELECT n.nspname, count(*)::int AS relations FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname NOT IN ('public', 'pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg\\_%' GROUP BY 1 ORDER BY 1`)).rows) {
      findings.push(finding("BLOCKING", "extra-schema", r.nspname, `${r.relations} relation(s) outside public would not reach the new frontend DB`));
    }
  }
  return findings;
}

async function runChecks(client, checks) {
  const results = [];
  for (const check of checks) {
    const sql = checkSql(check);
    await client.query("SAVEPOINT inventory_check");
    try {
      const { rows } = await client.query(sql.text, sql.values);
      results.push(rows[0] ?? {});
      await client.query("RELEASE SAVEPOINT inventory_check");
    } catch (error) {
      await client.query("ROLLBACK TO SAVEPOINT inventory_check");
      results.push({ error: error.message });
    }
  }
  return results;
}

async function rowCounts(client, tables) {
  const counts = {};
  for (const name of tables) {
    const { rows } = await client.query(`SELECT count(*)::text AS n FROM ${qualifiedName(name)}`);
    counts[name] = Number(rows[0].n);
  }
  return counts;
}

async function appliedMigrations(client) {
  const { rows } = await client.query(`
    SELECT migration_name AS name, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS "rolledBack"
    FROM ${qualifiedName("_prisma_migrations")} ORDER BY started_at, migration_name`);
  return rows;
}

/**
 * Connect and pin the catalog search_path. Returns null when the database does
 * not exist. A client that connected is pushed onto `owned` before anything
 * else can fail, so the caller's finally closes it.
 */
async function openSource(config, owned) {
  const client = new pg.Client(config);
  try {
    await client.connect();
  } catch (error) {
    if (error.code === "3D000") return null; // database does not exist
    throw error;
  }
  owned.push(client);
  await pinSearchPath(client);
  return client;
}

/** Close every client; one failing to close does not keep the others open. */
async function closeAll(clients) {
  await Promise.allSettled(clients.map((client) => client.end()));
}

/**
 * Build the inventory report. `connections` is { app, frontend } as from
 * connectionsFromEnv; `meta` carries mode and image identity for the receipt.
 */
export async function inventory({ app, frontend }, meta = {}, expected = readExpectedCatalog(), migrationAudit = readMigrationAudit()) {
  const owned = [];
  try {
    const appClient = await openSource(app, owned);
    if (!appClient) throw new Error(`app database ${app.database} does not exist`);
    const frontendClient = await openSource(frontend, owned);
    let sameDatabase = false;
    if (frontendClient) {
      try {
        await assertDistinctDatabases(appClient, frontendClient);
      } catch (error) {
        if (!/SAME database/.test(error.message)) throw error;
        sameDatabase = true;
      }
    }
    const clients = [appClient, frontendClient].filter(Boolean);
    for (const client of clients) await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const appTables = await publicTables(appClient);
    const frontendTables = frontendClient && !sameDatabase ? await publicTables(frontendClient) : [];
    const { layout, source } = detectLayout({ appTables, frontendExists: Boolean(frontendClient), frontendTables, sameDatabase });
    const findings = [];
    const report = {
      tool: "tenant-db-inventory", version: REPORT_VERSION, generatedAt: new Date().toISOString(),
      mode: meta.mode ?? null, frontendImage: meta.frontendImage ?? null, expectedCatalogSha256: expected.sha256,
      migrationAuditSha256: migrationAudit.sha256,
      migrations: migrationNames(),
      app: { database: app.database, tables: appTables.length },
      frontend: { database: frontend.database, exists: Boolean(frontendClient), sameAsApp: sameDatabase, tables: frontendTables.length },
      layout, source, tables: [], findings, verdict: null,
      apply: "not available in this version; the cutover is TASK-1289",
    };
    if (sameDatabase) {
      findings.push(finding("BLOCKING", "frontend-url-is-app-db", frontend.database,
        "the frontend database URL resolves to the app database; configure a separate frontend database name before migrating"));
    }
    if (layout === "separated") {
      const applied = await appliedMigrations(frontendClient);
      const expectedNames = new Set(report.migrations);
      report.frontend.appliedMigrations = applied;
      for (const row of applied) {
        if (!expectedNames.has(row.name)) findings.push(finding("WARNING", "unknown-migration", row.name, "applied migration is not in this image"));
        if (!row.finished && !row.rolledBack) findings.push(finding("WARNING", "unfinished-migration", row.name, "migration started but never finished"));
      }
      const done = new Set(applied.filter((row) => row.finished && !row.rolledBack).map((row) => row.name));
      const pending = report.migrations.filter((name) => !done.has(name));
      if (pending.length) findings.push(finding("INFO", "pending-migrations", pending.join(", "), "`bootstrap.sh up` deploys these"));
    }
    if (source) {
      const sourceClient = source === "app" ? appClient : frontendClient;
      const sourceTables = source === "app" ? appTables : frontendTables;
      findings.push(...auditFindings(report.migrations.map((name) => ({ name, sha256: migrationSha256(name) })), migrationAudit.audit));
      const expectedTables = new Set(Object.keys(expected.catalog.tables));
      const classified = classifyTables(sourceTables, expectedTables, layout);
      const counted = classified.filter((entry) => entry.class !== "app").map((entry) => entry.name);
      const counts = await rowCounts(sourceClient, counted);
      const sourceCatalog = await introspectSchema(sourceClient);
      const catalogs = { source: sourceCatalog, expected: expected.catalog };
      const moved = classified.filter((entry) => entry.class === "moved").map((entry) => entry.name);
      const checks = [];
      for (const entry of classified) {
        const rows = counts[entry.name] ?? null;
        report.tables.push({ ...entry, rows });
        if (entry.class === "historic" || entry.class === "unknown") {
          findings.push(rows
            ? finding("BLOCKING", `${entry.class}-table-has-data`, entry.name, `${rows} row(s) that the migrated schema has no table for`)
            : finding("INFO", `${entry.class}-table-empty`, entry.name, "empty; not carried over"));
        }
        if (entry.class !== "moved") continue;
        const planned = planTable(entry.name, sourceCatalog.tables[entry.name], expected.catalog.tables[entry.name], catalogs);
        findings.push(...planned.findings);
        checks.push(...planned.checks);
      }
      for (const name of expectedTables) {
        if (!sourceTables.includes(name)) findings.push(finding("INFO", "added-table", name, "created empty by the migrations"));
      }
      const sequences = planSequences(moved, catalogs);
      findings.push(...sequences.findings);
      checks.push(...sequences.checks);
      const results = await runChecks(sourceClient, checks);
      checks.forEach((check, i) => {
        const evaluated = evaluateCheck(check, results[i]);
        if (evaluated) findings.push(evaluated);
      });
      findings.push(...await dependencyFindings(sourceClient, moved, layout));
      if (layout === "mixed" && frontendClient && !sameDatabase && frontendTables.length) {
        findings.push(finding("BLOCKING", "target-not-empty", frontend.database, `the frontend database already has ${frontendTables.length} table(s)`));
      }
    }
    for (const client of clients) await client.query("ROLLBACK");
    report.verdict = verdictFor(layout, findings);
    return report;
  } finally {
    await closeAll(owned);
  }
}

export function summarize(report) {
  const lines = [
    `layout: ${report.layout}${report.source ? ` (source: ${report.source} database)` : ""}`,
    `app database ${report.app.database}: ${report.app.tables} table(s); frontend database ${report.frontend.database}: ${report.frontend.exists ? `${report.frontend.tables} table(s)` : "does not exist"}`,
  ];
  if (report.tables.length) {
    const byClass = Object.groupBy(report.tables, (entry) => entry.class);
    for (const [kind, entries] of Object.entries(byClass)) {
      lines.push(`${kind}: ${entries.map((entry) => (entry.rows == null ? entry.name : `${entry.name}(${entry.rows})`)).join(", ")}`);
    }
  }
  for (const severity of ["BLOCKING", "WARNING", "INFO"]) {
    for (const f of report.findings.filter((entry) => entry.severity === severity)) {
      lines.push(`${severity} ${f.code} ${f.object}: ${f.detail}`);
    }
  }
  lines.push(`verdict: ${report.verdict}`, `apply: ${report.apply}`);
  return lines.map((line) => `[migrate-db] ${line}`).join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const report = await inventory(connectionsFromEnv(), {
      mode: process.env.TENANT_DB_MODE ?? null, frontendImage: process.env.TENANT_FRONTEND_IMAGE_REF ?? null,
    });
    console.error(summarize(report));
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    console.error(`[migrate-db] ${error.message}`);
    process.exitCode = 1;
  }
}
