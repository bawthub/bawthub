// TASK-4766: every column that can name a person is classified, so a new one
// can't silently survive "Delete my account".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { HANDLED_COLUMNS, PERSON_COLUMNS } from "./deletedPersonRows";

const schema = readFileSync(new URL("../../prisma/schema.prisma", import.meta.url), "utf8");

/** Every String or Json column, as Model.field. */
function textColumns(): string[] {
  const found: string[] = [];
  let model: string | null = null;
  for (const line of schema.split("\n")) {
    const open = /^model (\w+) \{/.exec(line);
    if (open) { model = open[1]; continue; }
    if (/^\}/.test(line)) { model = null; continue; }
    const field = /^\s+(\w+)\s+(?:String|Json)(?:\?|\[\])?(?:\s|$)/.exec(line);
    if (model && field) found.push(`${model}.${field[1]}`);
  }
  return found;
}

const LOOKS_LIKE_A_PERSON = /user|person|actor|author(?!iz)|owner|entityId|impersonat|[a-z]By([A-Z]|$)/i;

test("every column that looks like a person is classified", () => {
  const all = textColumns();
  const columns = all.filter((c) => LOOKS_LIKE_A_PERSON.test(c.split(".")[1]));
  assert.ok(columns.includes("UserPreference.entityId"), "the scan finds known columns");
  assert.deepEqual(columns.filter((c) => !(c in PERSON_COLUMNS)), [],
    "classify these in PERSON_COLUMNS (server/lib/deletedPersonRows.ts): delete, cascade, redact or keep");
  assert.deepEqual(Object.keys(PERSON_COLUMNS).filter((c) => !all.includes(c)), [],
    "PERSON_COLUMNS names columns the schema no longer has");
});

test("every delete and redact column has a step, and nothing else does", () => {
  const acted = Object.entries(PERSON_COLUMNS).filter(([, a]) => a === "delete" || a === "redact").map(([c]) => c)
    .filter((c) => c !== "AuthBootstrap.entityId").sort();
  assert.deepEqual([...HANDLED_COLUMNS].sort(), acted);
});

test("every cascade column really cascades from the sign-in row", () => {
  for (const column of Object.entries(PERSON_COLUMNS).filter(([, a]) => a === "cascade").map(([c]) => c)) {
    const [model, field] = column.split(".");
    const body = new RegExp(`^model ${model} \\{([\\s\\S]*?)^\\}`, "m").exec(schema)![1];
    assert.match(body, new RegExp(`AuthUser\\??\\s+@relation\\(fields: \\[${field}\\], references: \\[id\\], onDelete: Cascade\\)`), column);
  }
});
