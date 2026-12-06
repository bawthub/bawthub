import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import { FRONTEND_TABLES, migrationNames, readExpectedCatalog } from "./tenant-db-catalog.mjs";
import {
  auditFindings, checkSql, classifyTables, detectLayout, evaluateCheck, inventory, isConstantDefault, planSequences, planTable,
  summarize, verdictFor,
} from "./tenant-db-inventory.mjs";

const column = (name, type, extra = {}) => ({
  name, type, notNull: false, default: null, identity: "", generated: "", enumType: null, isArray: false, ...extra,
});
const tableOf = (columns, extra = {}) => ({ columns, uniqueKeys: [], foreignKeys: [], otherConstraints: [], ...extra });
const emptyCatalog = { tables: {}, enums: {}, sequences: {} };
const kinds = (planned) => planned.checks.map((check) => check.kind);
const codes = (findings) => findings.map((f) => f.code);

test("the committed expected catalog covers exactly the frontend tables and committed migrations", () => {
  const { catalog, sha256 } = readExpectedCatalog();
  assert.deepEqual(Object.keys(catalog.tables).sort(), [...FRONTEND_TABLES].sort());
  assert.deepEqual(catalog.migrations, migrationNames());
  assert.match(sha256, /^[0-9a-f]{64}$/);
});

test("layouts: mixed, db-push, separated, fresh, and a shared database URL", () => {
  assert.deepEqual(detectLayout({ appTables: ["sessions", "AgentTask"], frontendExists: false, frontendTables: [] }), { layout: "mixed", source: "app" });
  assert.deepEqual(detectLayout({ appTables: ["sessions", "CameraPreset"], frontendExists: false, frontendTables: [] }).layout, "mixed");
  assert.deepEqual(detectLayout({ appTables: ["sessions"], frontendExists: true, frontendTables: ["AgentTask"] }), { layout: "db-push", source: "frontend" });
  assert.deepEqual(detectLayout({ appTables: ["sessions"], frontendExists: true, frontendTables: ["_prisma_migrations", "AgentTask"] }), { layout: "separated", source: null });
  assert.deepEqual(detectLayout({ appTables: ["sessions"], frontendExists: false, frontendTables: [] }), { layout: "fresh", source: null });
  assert.deepEqual(detectLayout({ appTables: ["sessions"], frontendExists: true, frontendTables: [], sameDatabase: true }), { layout: "mixed", source: "app" });
});

test("classification separates moved, historic, app and unknown tables", () => {
  const expected = new Set(["AgentTask"]);
  assert.deepEqual(classifyTables(["AgentTask", "CameraPreset", "sessions"], expected, "mixed").map((t) => t.class), ["moved", "historic", "app"]);
  assert.deepEqual(classifyTables(["AgentTask", "sessions"], expected, "db-push").map((t) => t.class), ["moved", "unknown"]);
});

test("constant defaults are literals; function defaults are not", () => {
  for (const value of ["'INFO'::\"NotificationSeverity\"", "0", "true", "'{}'::jsonb", "'General'::text", "'it''s'::text"]) assert.ok(isConstantDefault(value), value);
  for (const value of ["CURRENT_TIMESTAMP", "now()", "gen_random_uuid()", "nextval('\"A_id_seq\"'::regclass)", null]) assert.ok(!isConstantDefault(value), String(value));
});

test("a source-only column needs a non-null count; matching columns need nothing", () => {
  const source = tableOf([column("id", "text", { notNull: true }), column("legacy", "text")]);
  const expected = tableOf([column("id", "text", { notNull: true })]);
  const planned = planTable("T", source, expected, { source: emptyCatalog, expected: emptyCatalog });
  assert.deepEqual(planned.findings, []);
  assert.deepEqual(planned.checks.map((c) => [c.kind, c.column]), [["nonNull", "legacy"]]);
});

test("added columns: constant default and NULL are copy-safe; computed values block; required-without-default needs a row count", () => {
  const source = tableOf([column("id", "text")]);
  const expected = tableOf([
    column("id", "text"),
    column("severity", "\"Sev\"", { notNull: true, default: "'INFO'::\"Sev\"", enumType: "Sev" }),
    column("createdAt", "timestamp(3) without time zone", { notNull: true, default: "CURRENT_TIMESTAMP" }),
    column("seq", "integer", { notNull: true, identity: "a" }),
    column("total", "integer", { generated: "s", default: "(1 + 1)" }),
    column("note", "text"),
    column("must", "text", { notNull: true }),
  ]);
  const planned = planTable("T", source, expected, { source: emptyCatalog, expected: emptyCatalog });
  assert.deepEqual(planned.findings.map((f) => [f.severity, f.code, f.object]), [
    ["INFO", "added-column-constant-default", "T.severity"],
    ["BLOCKING", "added-column-computed-default", "T.createdAt"],
    ["BLOCKING", "added-column-computed-default", "T.seq"],
    ["BLOCKING", "added-column-computed-default", "T.total"],
    ["INFO", "added-column-null", "T.note"],
  ]);
  assert.deepEqual(kinds(planned), ["rowsForRequiredColumn"]);
});

test("the real expected AgentTask.createdAt, absent from an old source, blocks", () => {
  const { catalog } = readExpectedCatalog();
  const target = catalog.tables.AgentTask;
  const source = tableOf(target.columns.filter((c) => c.name !== "createdAt"));
  const planned = planTable("AgentTask", source, target, { source: catalog, expected: catalog });
  assert.ok(planned.findings.some((f) => f.severity === "BLOCKING" && f.code === "added-column-computed-default" && f.object === "AgentTask.createdAt"));
});

test("type mismatches block; enum label supersets and NOT NULL tightening need data checks", () => {
  const catalogs = { source: { ...emptyCatalog, enums: { Role: ["A", "B", "OLD"] } }, expected: { ...emptyCatalog, enums: { Role: ["A", "B"] } } };
  const source = tableOf([column("n", "integer"), column("r", "\"Role\"", { enumType: "Role" }), column("s", "text")]);
  const expected = tableOf([column("n", "bigint"), column("r", "\"Role\"", { enumType: "Role", notNull: true }), column("s", "text", { notNull: true })]);
  const planned = planTable("T", source, expected, catalogs);
  assert.deepEqual(codes(planned.findings), ["type-mismatch"]);
  assert.deepEqual(kinds(planned), ["enumLabels", "nulls", "nulls"]);
  assert.deepEqual(planned.checks[0].labels, ["OLD"]);
});

test("identity or generated differences block", () => {
  const planned = planTable("T", tableOf([column("id", "integer", { identity: "d" })]), tableOf([column("id", "integer")]), { source: emptyCatalog, expected: emptyCatalog });
  assert.deepEqual(codes(planned.findings), ["column-kind-mismatch"]);
});

test("unique keys and foreign keys are checked against the data even when the source declares them", () => {
  const cols = [column("id", "text"), column("taskId", "text"), column("slug", "text")];
  const expected = tableOf(cols, {
    uniqueKeys: [{ name: "T_pkey", primary: true, columns: ["id"], predicate: null, plain: true }, { name: "T_slug_key", primary: false, columns: ["slug"], predicate: null, plain: true }],
    foreignKeys: [{ name: "T_taskId_fkey", columns: ["taskId"], refTable: "Task", refColumns: ["id"], def: "FOREIGN KEY (\"taskId\") REFERENCES \"Task\"(id)" }],
  });
  const enforcedSource = tableOf(cols, {
    uniqueKeys: [{ name: "pk", primary: true, columns: ["id"] }, { name: "u", primary: false, columns: ["slug"] }],
    foreignKeys: [{ name: "fk", columns: ["taskId"], refTable: "Task", refSchema: "public", refColumns: ["id"], validated: true }],
  });
  const catalogs = { source: { ...emptyCatalog, tables: { Task: tableOf([column("id", "text")]) } }, expected: emptyCatalog };
  assert.deepEqual(kinds(planTable("T", enforcedSource, expected, catalogs)), ["duplicates", "duplicates", "orphans"]);
  const bare = planTable("T", tableOf(cols), expected, catalogs);
  assert.deepEqual(kinds(bare), ["duplicates", "duplicates", "orphans"]);
  assert.equal(bare.checks[2].parentPresent, true);
  assert.equal(planTable("T", tableOf(cols), expected, { source: emptyCatalog, expected: emptyCatalog }).checks[2].parentPresent, false);
});

test("partial unique keys are checked under their predicate; unsupported target forms block", () => {
  const cols = [column("id", "text"), column("taskId", "text"), column("isPrimary", "boolean")];
  const expected = tableOf(cols, {
    uniqueKeys: [
      { name: "T_one_primary", primary: false, columns: ["taskId"], predicate: "(\"isPrimary\" = true)", plain: true },
      { name: "T_expr", primary: false, columns: [], predicate: null, plain: false },
    ],
    otherConstraints: [{ name: "T_excl", type: "x", def: "EXCLUDE USING gist (id WITH =)", expression: null, columns: null }],
  });
  const planned = planTable("T", tableOf(cols), expected, { source: emptyCatalog, expected: emptyCatalog });
  assert.deepEqual(planned.checks.map((c) => [c.kind, c.object, c.predicate]), [["duplicates", "T:T_one_primary", "(\"isPrimary\" = true)"]]);
  assert.deepEqual(planned.findings.map((f) => [f.severity, f.code, f.object]), [
    ["BLOCKING", "unsupported-target-constraint", "T:T_excl"], ["BLOCKING", "unsupported-target-unique", "T:T_expr"],
  ]);
  assert.match(checkSql(planned.checks[0]).text, /WHERE s\."taskId" IS NOT NULL AND \(\("isPrimary" = true\)\) GROUP BY "taskId"/);
});

test("a target CHECK is counted against the rows; one over a new column, or with no expression, blocks", () => {
  const check = (name, expression, columns) => ({ name, type: "c", def: `CHECK (${expression})`, expression, columns });
  const expected = tableOf([column("id", "text"), column("a", "boolean"), column("b", "boolean")], {
    otherConstraints: [
      check("T_ab", "(NOT (a AND b))", ["a", "b"]),
      { name: "T_bare", type: "c", def: "CHECK ((id <> ''::text))" },
    ],
  });
  const planned = planTable("T", tableOf([column("id", "text"), column("a", "boolean"), column("b", "boolean")]), expected, { source: emptyCatalog, expected: emptyCatalog });
  assert.deepEqual(planned.checks.map((c) => [c.kind, c.object, c.predicate]), [["checkViolations", "T:T_ab", "(NOT (a AND b))"]]);
  assert.deepEqual(codes(planned.findings), ["unsupported-target-constraint"]);
  assert.equal(checkSql(planned.checks[0]).text, `SELECT count(*)::text AS count FROM "public"."T" s WHERE NOT ((NOT (a AND b)))`);
  assert.equal(evaluateCheck(planned.checks[0], { count: "0" }), null);
  assert.deepEqual([evaluateCheck(planned.checks[0], { count: "2" }).severity, evaluateCheck(planned.checks[0], { count: "2" }).code], ["BLOCKING", "check-violation"]);

  // A new nullable column with no default is NULL on every copied row: checked with NULL projected.
  const older = planTable("T", tableOf([column("id", "text"), column("a", "boolean")]), expected, { source: emptyCatalog, expected: emptyCatalog });
  assert.deepEqual(older.checks.map((c) => [c.kind, c.object, c.nullColumns]), [["checkViolations", "T:T_ab", [{ name: "b", type: "boolean" }]]]);
  assert.equal(checkSql(older.checks[0]).text, `SELECT count(*)::text AS count FROM (SELECT r.*, NULL::boolean AS "b" FROM "public"."T" r) s WHERE NOT ((NOT (a AND b)))`);
  assert.deepEqual(codes(older.findings.filter((f) => f.severity === "BLOCKING")), ["unsupported-target-constraint"]);

  // Any other new column (default, NOT NULL, identity, generated) still fails closed.
  const defaulted = { ...expected, columns: [column("id", "text"), column("a", "boolean"), column("b", "boolean", { default: "true" })] };
  const blocked = planTable("T", tableOf([column("id", "text"), column("a", "boolean")]), defaulted, { source: emptyCatalog, expected: emptyCatalog });
  assert.deepEqual(blocked.checks, []);
  assert.deepEqual(blocked.findings.filter((f) => f.object === "T:T_ab").map((f) => [f.severity, f.code, f.detail]), [["BLOCKING", "added-column-in-check", "CHECK uses new column(s) b whose copied values the inventory cannot check"]]);
});

test("the real AgentTaskSession one-primary-per-task index is checked", () => {
  const { catalog } = readExpectedCatalog();
  const target = catalog.tables.AgentTaskSession;
  const planned = planTable("AgentTaskSession", structuredClone(target), target, { source: catalog, expected: catalog });
  const check = planned.checks.find((c) => c.object === "AgentTaskSession:AgentTaskSession_one_primary_per_task");
  assert.deepEqual([check?.kind, check?.columns, check?.predicate], ["duplicates", ["taskId"], "(\"isPrimary\" = true)"]);
  for (const t of Object.values(catalog.tables)) {
    for (const c of t.otherConstraints) assert.ok(c.type === "c" && c.expression && Array.isArray(c.columns), `${c.name} has an inventory check`);
  }
  const auth = planTable("AuthUser", structuredClone(catalog.tables.AuthUser), catalog.tables.AuthUser, { source: catalog, expected: catalog });
  assert.deepEqual(auth.checks.filter((c) => c.kind === "checkViolations").map((c) => c.object), ["AuthUser:AuthUser_placeholder_unverified"]);
  assert.ok(Object.values(catalog.tables).every((t) => t.uniqueKeys.every((k) => k.plain)), "every current target unique index is supported");
});

test("keys over added columns: an all-NULL column satisfies them; any other added column blocks", () => {
  const source = tableOf([column("id", "text")]);
  const expected = tableOf([column("id", "text"), column("note", "text"), column("kind", "text", { notNull: true, default: "'a'::text" })], {
    uniqueKeys: [
      { name: "T_note_key", columns: ["id", "note"], predicate: null, plain: true },
      { name: "T_kind_key", columns: ["kind"], predicate: null, plain: true },
    ],
    foreignKeys: [
      { name: "T_note_fkey", columns: ["note"], refTable: "P", refColumns: ["id"], def: "FOREIGN KEY (note) REFERENCES \"P\"(id)" },
      { name: "T_kind_fkey", columns: ["kind"], refTable: "P", refColumns: ["id"], def: "FOREIGN KEY (kind) REFERENCES \"P\"(id) MATCH FULL" },
    ],
  });
  const planned = planTable("T", source, expected, { source: emptyCatalog, expected: emptyCatalog });
  assert.deepEqual(planned.checks, []);
  assert.deepEqual(planned.findings.filter((f) => f.severity === "BLOCKING").map((f) => [f.code, f.object]), [
    ["added-column-in-key", "T:T_kind_key"], ["unsupported-target-constraint", "T:T_kind_fkey"],
  ]);
});

test("sequences must match field by field; a match gets a range check", () => {
  const seq = { type: "integer", start: "1", increment: "1", min: "1", max: "2147483647", cache: "1", cycle: false, ownedByTable: "A", ownedByColumn: "id" };
  const expected = { ...emptyCatalog, sequences: { A_id_seq: seq } };
  const same = planSequences(["A"], { source: { ...emptyCatalog, sequences: { old_seq: seq } }, expected });
  assert.deepEqual(same.findings, []);
  assert.deepEqual(same.checks.map((c) => [c.kind, c.sequence]), [["sequenceRange", "old_seq"]]);
  const differs = planSequences(["A"], { source: { ...emptyCatalog, sequences: { old_seq: { ...seq, increment: "2" } } }, expected });
  assert.deepEqual(codes(differs.findings), ["sequence-definition"]);
  assert.match(differs.findings[0].detail, /increment: source 2, target 1/);
  assert.deepEqual(codes(planSequences(["A"], { source: emptyCatalog, expected }).findings), ["sequence-unmapped"]);
  assert.deepEqual(planSequences(["B"], { source: emptyCatalog, expected }).findings, []);
});

test("check results become findings by count", () => {
  const object = "T.c";
  assert.equal(evaluateCheck({ kind: "nonNull", object }, { count: "3" }).code, "dropped-column-has-data");
  assert.equal(evaluateCheck({ kind: "nonNull", object }, { count: "0" }).code, "dropped-column-empty");
  assert.equal(evaluateCheck({ kind: "nulls", object }, { count: "0" }), null);
  assert.equal(evaluateCheck({ kind: "nulls", object }, { count: "1" }).severity, "BLOCKING");
  assert.equal(evaluateCheck({ kind: "enumLabels", object, labels: ["OLD"] }, { count: "0" }).severity, "INFO");
  assert.equal(evaluateCheck({ kind: "duplicates", object, columns: ["a"] }, { count: "2" }).code, "unique-violation");
  assert.equal(evaluateCheck({ kind: "orphans", object, refTable: "P" }, { count: "1" }).code, "foreign-key-violation");
  assert.equal(evaluateCheck({ kind: "rowsForRequiredColumn", object }, { count: "0" }).severity, "INFO");
  assert.equal(evaluateCheck({ kind: "sequenceRange", object, min: "1", max: "10" }, { lastValue: "11" }).code, "sequence-out-of-range");
  assert.equal(evaluateCheck({ kind: "sequenceRange", object, min: "1", max: "9223372036854775807" }, { lastValue: "9223372036854775807" }), null);
  assert.equal(evaluateCheck({ kind: "nulls", object }, { error: "boom" }).code, "check-failed");
});

test("check SQL quotes identifiers and binds enum labels", () => {
  const sql = checkSql({ kind: "enumLabels", table: 'we"ird', column: "r", isArray: true, labels: ["OLD"] });
  assert.match(sql.text, /FROM "public"\."we""ird" WHERE EXISTS \(SELECT 1 FROM unnest\("r"\)/);
  assert.deepEqual(sql.values, [["OLD"]]);
  const orphans = checkSql({ kind: "orphans", table: "C", columns: ["a", "b"], refTable: "P", refColumns: ["x", "y"], parentPresent: true });
  assert.match(orphans.text, /"public"\."C" c WHERE c\."a" IS NOT NULL AND c\."b" IS NOT NULL AND NOT EXISTS \(SELECT 1 FROM "public"\."P" p WHERE p\."x" = c\."a" AND p\."y" = c\."b"\)/);
  assert.doesNotMatch(checkSql({ kind: "orphans", table: "C", columns: ["a"], refTable: "P", refColumns: ["x"], parentPresent: false }).text, /NOT EXISTS/);
  assert.equal(checkSql({ kind: "sequenceRange", sequence: "A_id_seq", min: "1", max: "9" }).text, 'SELECT last_value::text AS "lastValue" FROM "public"."A_id_seq"');
  for (const kind of ["nonNull", "rowsForRequiredColumn", "nulls", "duplicates"]) {
    assert.match(checkSql({ kind, table: "T", column: "c", columns: ["c"] }).text, /FROM "public"\."T"/, kind);
  }
});

test("migrations must be audited copy-safe at their exact bytes", () => {
  const audit = { a: { sha256: "1", class: "schema-additive" }, b: { sha256: "2", class: "transforming" }, c: { sha256: "3", class: "schema-additive" },
    e: { sha256: "5", class: "table-removal" } };
  const findings = auditFindings([{ name: "a", sha256: "1" }, { name: "b", sha256: "2" }, { name: "c", sha256: "x" }, { name: "d", sha256: "4" },
    { name: "e", sha256: "5" }], audit);
  assert.deepEqual(findings.map((f) => [f.severity, f.code, f.object]), [
    ["BLOCKING", "transforming-migration", "b"], ["BLOCKING", "migration-audit-mismatch", "c"], ["BLOCKING", "unaudited-migration", "d"],
  ]);
});

test("a frontend connection failure still closes the app connection", async () => {
  const { connect, query, end } = pg.Client.prototype;
  const ended = [];
  pg.Client.prototype.connect = async function fakeConnect() {
    if (this.connectionParameters.database === "fe") throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
  };
  pg.Client.prototype.query = async () => ({ rows: [] });
  pg.Client.prototype.end = async function fakeEnd() { ended.push(this.connectionParameters.database); };
  try {
    await assert.rejects(inventory({ app: { database: "app" }, frontend: { database: "fe" } }), /ECONNREFUSED/);
    assert.deepEqual(ended, ["app"]);
    ended.length = 0;
    pg.Client.prototype.query = async function failingQuery() { throw new Error("SET failed"); };
    await assert.rejects(inventory({ app: { database: "app" }, frontend: { database: "fe" } }), /SET failed/);
    assert.deepEqual(ended, ["app"]);
  } finally {
    Object.assign(pg.Client.prototype, { connect, query, end });
  }
});

test("verdict: nothing to do, compatible, or blocked", () => {
  assert.equal(verdictFor("fresh", []), "nothing-to-do");
  assert.equal(verdictFor("separated", [{ severity: "WARNING" }]), "nothing-to-do");
  assert.equal(verdictFor("mixed", [{ severity: "INFO" }, { severity: "WARNING" }]), "compatible");
  assert.equal(verdictFor("db-push", [{ severity: "BLOCKING" }]), "blocked");
});

test("the summary lists blocking findings first and says apply is not available", () => {
  const text = summarize({
    layout: "mixed", source: "app", app: { database: "a", tables: 3 }, frontend: { database: "f", exists: false, tables: 0 },
    tables: [{ name: "AgentTask", class: "moved", rows: 2 }, { name: "sessions", class: "app", rows: null }],
    findings: [{ severity: "INFO", code: "i", object: "o", detail: "d" }, { severity: "BLOCKING", code: "b", object: "o", detail: "d" }],
    verdict: "blocked", apply: "not available in this version; the cutover is TASK-1289",
  });
  assert.ok(text.indexOf("BLOCKING b") < text.indexOf("INFO i"));
  assert.match(text, /moved: AgentTask\(2\)/);
  assert.match(text, /app: sessions/);
  assert.match(text, /verdict: blocked/);
  assert.match(text, /TASK-1289/);
});
