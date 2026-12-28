// TASK-4512: task search orders the closest tasks by meaning and shared words.
// Real migrations, stubbed embeddings. Set TENANT_PG_TEST_URL to a THROWAWAY
// cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let prisma: typeof import("./prisma")["prisma"];
let search: typeof import("./taskEmbeddings")["searchTasksSemantic"];

/** A unit vector at `degrees` from the question's, so distance grows with it. */
const vector = (degrees: number) => {
  const angle = (degrees * Math.PI) / 180;
  return [Math.cos(angle), Math.sin(angle), ...Array(382).fill(0)];
};

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t4512");
  process.env.DATABASE_URL = db.url;
  mock.module("./embeddings", { namedExports: { embedTexts: async (texts: string[]) => texts.map(() => vector(0)) } });
  ({ prisma } = await import("./prisma"));
  ({ searchTasksSemantic: search } = await import("./taskEmbeddings"));
});

after(async () => {
  if (skip) return;
  await prisma.$disconnect();
  await db?.close();
});

beforeEach(async () => { if (!skip) await db!.raw.query(`DELETE FROM "AgentTask"`); });

async function add(id: string, degrees: number, title: string, fields: { description?: string; response?: string; status?: string } = {}) {
  await db!.raw.query(
    `INSERT INTO "AgentTask" ("id", "shortId", "title", "description", "response", "status", "updatedAt", "embedding")
     VALUES ($1, $1, $2, $3, $4, $5::"TaskStatus", now(), $6::vector)`,
    [id, title, fields.description ?? null, fields.response ?? null, fields.status ?? "QUEUED",
      `[${vector(degrees).join(",")}]`]);
}

const found = async (query: string, limit = 3) => (await search(query, { limit })).results.map((row) => row.id);

test("a task tenth by meaning with the rare words in its title reaches the first three", { skip }, async () => {
  // The closest card shares no words; each farther one shares one more, in its
  // description. So meaning and words disagree about all but the answer.
  const common = ["quicker", "replies", "voice", "phone", "board", "setup", "call", "timer"];
  for (let i = 0; i <= common.length; i++) {
    await add(`near${i}`, 10 + i, `Card ${i}`, { description: common.slice(0, i).join(" ") });
  }
  await add("answer", 30, "Reasoning effort switch");
  // near0 is 1st and 10th, the answer 10th and 1st: a tie, which meaning wins.
  assert.deepEqual(await found(`Reasoning effort switch: ${common.join(" ")}`, 2), ["near0", "answer"]);
});

test("no shared words leaves the order by meaning", { skip }, async () => {
  await add("third", 30, "Gamma");
  await add("first", 10, "Alpha");
  await add("second", 20, "Beta");
  assert.deepEqual(await found("login broken"), ["first", "second", "third"]);
});

test("deleted tasks stay out, and very long text or odd punctuation is searched", { skip }, async () => {
  await add("gone", 5, "Passkey sign-in", { status: "DELETED" });
  const words = Array.from({ length: 300_000 }, (_, i) => `w${i}`).join(" ");
  await add("long", 10, "Passkey sign-in", { response: words });
  assert.deepEqual(await found(`passkey's "sign-in" & | ! :* \\ (`), ["long"]);
});
