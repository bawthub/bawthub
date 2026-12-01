// TASK-1396 guard: every AgentTask / AgentStep write goes through the task
// write handler (server/lib/taskWrites/), so its invariants, audit and
// task_changed publish cannot be skipped. Scans product source for Prisma
// writes to those models (and project deletes, which take their tasks with
// them) and for raw SQL that writes their tables. The one write allowed
// outside is the embedding refresh, which only sets embedding columns and
// changes nothing a task view shows.
//
// A partial ratchet: SQL with a computed table name, and nested relation
// writes through another model, are not detected. Extend it; never allowlist
// around it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SCANNED = ["server", "src", "scripts", "prisma"];
const SKIPPED_DIRS = new Set(["node_modules", "dist", "migrations", "sql", "backfills"]);
const SOURCE = /\.(ts|tsx|js|mjs|cjs)$/;
// Tests and test databases build fixtures with direct writes.
const TEST_FILE = /(\.test\.(ts|tsx|js|mjs|cjs)|TestDb\.ts|[/\\]pgTestDatabase\.ts)$/;
const HANDLER_DIR = ["server", "lib", "taskWrites"].join(sep) + sep;

/** The embedding refresh's columns: derived data, invisible to task views. */
const EMBEDDING_COLUMNS = new Set(["embedding", "responseEmbedding", "embeddingTextHash", "embeddingUpdatedAt"]);

const PRISMA_WRITE = /\b(agentTask|agentStep)\s*\??\.\s*(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\b/g;
const PROJECT_DELETE = /\bagentProject\s*\??\.\s*(delete|deleteMany)\b/g;
const DYNAMIC_DELEGATE = /\[\s*["'`](agentTask|agentStep)["'`]\s*\]/g;
const RAW_WRITE = /\b(UPDATE|INSERT\s+INTO|DELETE\s+FROM|MERGE\s+INTO|TRUNCATE(?:\s+TABLE)?)\s+(?:ONLY\s+)?(?:"?\w+"?\.)?"(AgentTask|AgentStep)"/gi;

interface Finding { file: string; line: number; text: string }

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

/** Columns an UPDATE statement assigns, read from its SET clause (interpolations blanked). */
export function updatedColumns(statement: string): string[] {
  const flat = statement.replace(/\$\{[^}]*\}/g, "?");
  const set = /\bSET\b([\s\S]*?)(?:\bWHERE\b|\bFROM\b|\bRETURNING\b|$)/i.exec(flat);
  if (!set) return [];
  return [...set[1].matchAll(/(?:^|,)\s*"?(\w+)"?\s*=/g)].map((m) => m[1]);
}

/** The raw statement starting at `index`: up to the end of its template literal or string. */
function statementAt(source: string, index: number): string {
  const end = source.slice(index).search(/[`"']\s*[,);]|`/);
  return end === -1 ? source.slice(index) : source.slice(index, index + end + 1);
}

/** Task-row writes in `source` that bypass the handler. */
export function taskWriteFindings(file: string, source: string): Finding[] {
  const found: Finding[] = [];
  const add = (index: number, text: string) => found.push({ file, line: lineOf(source, index), text });
  for (const re of [PRISMA_WRITE, PROJECT_DELETE, DYNAMIC_DELEGATE]) {
    for (const m of source.matchAll(re)) add(m.index!, m[0]);
  }
  for (const m of source.matchAll(RAW_WRITE)) {
    const statement = statementAt(source, m.index!);
    if (/^UPDATE$/i.test(m[1])) {
      const columns = updatedColumns(statement);
      if (columns.length > 0 && columns.every((column) => EMBEDDING_COLUMNS.has(column))) continue;
    }
    add(m.index!, statement.split("\n")[0].trim());
  }
  return found;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : sourceFiles(path);
    return SOURCE.test(entry.name) && !TEST_FILE.test(path) ? [path] : [];
  });
}

const files = SCANNED.flatMap((dir) => sourceFiles(join(ROOT, dir))).map((path) => ({
  file: relative(ROOT, path),
  source: readFileSync(path, "utf8"),
}));

test("no AgentTask or AgentStep write outside server/lib/taskWrites/ (Prisma or raw SQL)", () => {
  assert.ok(files.length > 100, `scanned ${files.length} files; the walk is broken`);
  const outside = files.filter(({ file }) => !file.startsWith(HANDLER_DIR));
  assert.deepEqual(outside.flatMap(({ file, source }) => taskWriteFindings(file, source)), []);
});

test("the embedding refresh is a raw AgentTask UPDATE the guard sees and allows on its columns alone", () => {
  const embeddings = files.find(({ file }) => file === join("server", "lib", "taskEmbeddings.ts"));
  assert.ok(embeddings, "taskEmbeddings.ts moved; point this test at the embedding refresh");
  const updates = [...embeddings.source.matchAll(RAW_WRITE)].map((m) => updatedColumns(statementAt(embeddings.source, m.index!)));
  assert.deepEqual(updates, [["embedding", "responseEmbedding", "embeddingTextHash", "embeddingUpdatedAt"]]);
});

test("inside the handler, only rows.ts writes AgentTask through Prisma, and no raw SQL sets status", () => {
  const inside = files.filter(({ file }) => file.startsWith(HANDLER_DIR));
  assert.ok(inside.some(({ file }) => file.endsWith("rows.ts")));
  const prismaTaskWrites = inside.flatMap(({ file, source }) =>
    [...source.matchAll(PRISMA_WRITE)].filter((m) => m[1] === "agentTask").map(() => file));
  assert.deepEqual([...new Set(prismaTaskWrites)], [join("server", "lib", "taskWrites", "rows.ts")]);
  const rawStatus = inside.flatMap(({ file, source }) => [...source.matchAll(RAW_WRITE)]
    .filter((m) => /^UPDATE$/i.test(m[1]) && m[2] === "AgentTask")
    .filter((m) => updatedColumns(statementAt(source, m.index!)).includes("status"))
    .map((m) => `${file}:${lineOf(source, m.index!)}`));
  assert.deepEqual(rawStatus, []);
});

test("the detector flags each write shape and allows embedding-only updates and reads", () => {
  const flagged = [
    "await prisma.agentTask.update({ where: { id } })",
    "await tx.agentStep?.deleteMany({})",
    "await prisma.agentTask.upsert({})",
    "await prisma.agentProject.delete({ where: { id } })",
    "const delegate = prisma[\"agentTask\"];",
    "await tx.$executeRaw`UPDATE \"AgentTask\" SET \"status\" = 'QUEUED' WHERE id = ${id}`;",
    "await tx.$executeRaw`UPDATE \"AgentTask\" SET \"embedding\" = ${e}::vector, \"status\" = 'QUEUED' WHERE id = ${id}`;",
    "await tx.$executeRaw`delete from \"AgentStep\" WHERE id = ${id}`;",
    "await tx.$executeRaw`INSERT INTO public.\"AgentTask\" (id) VALUES (${id})`;",
    "await raw.query('TRUNCATE \"AgentStep\"');",
  ];
  for (const snippet of flagged) assert.equal(taskWriteFindings("x.ts", snippet).length, 1, snippet);
  const allowed = [
    "await tx.$executeRaw`UPDATE \"AgentTask\" SET \"embedding\" = ${e}::vector, \"embeddingUpdatedAt\" = now() WHERE \"id\" = ${id}`;",
    "await prisma.agentTask.findMany({})",
    "await prisma.agentTaskSession.create({})",
    "await tx.$executeRaw`UPDATE \"AgentTaskTurn\" SET \"turnId\" = ${t}`;",
    "await tx.$queryRaw`SELECT id FROM \"AgentTask\" WHERE id = ${id} FOR UPDATE`;",
  ];
  for (const snippet of allowed) assert.deepEqual(taskWriteFindings("x.ts", snippet), [], snippet);
});
