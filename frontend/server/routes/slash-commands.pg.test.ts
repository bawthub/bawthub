// TASK-1694 one-binding invariant against real PostgreSQL: racing partial PUTs
// never leave a slash command with both a prompt template and an actionId.
// Applies the real migrations to a fresh database (pgTestDatabase.ts: set
// TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import type { AppEnv } from "../lib/env";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../lib/pgTestDatabase";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let app: Hono<AppEnv>;
let seq = 0;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t1694");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../lib/prisma"));
  const { createSlashCommandRoutes } = await import("./slash-commands");
  app = createSlashCommandRoutes(prisma);
});

after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

const BASE = "/api/preferences/slash-commands";
const send = (method: string, path: string, body: unknown) =>
  app.request(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const invalidRows = () =>
  prisma.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "SlashCommand" WHERE ("actionId" IS NULL) = (btrim("template") = '')`;

test("racing partial PUTs never leave a command with both or neither binding", { skip }, async () => {
  for (let round = 0; round < 25; round++) {
    // Codex's repro: a prompt command, one PUT adds an action while another edits the prompt.
    const created = await send("POST", BASE, { trigger: `p${++seq}`, template: "old prompt" });
    assert.equal(created.status, 201);
    const { id } = (await created.json()) as { id: string };
    const results = await Promise.all([
      send("PUT", `${BASE}/${id}`, { template: "", actionId: "message-bots" }),
      send("PUT", `${BASE}/${id}`, { template: "new prompt" }),
      send("PUT", `${BASE}/${id}`, { actionId: null }),
      send("PUT", `${BASE}/${id}`, { template: "other prompt", actionId: null }),
    ]);
    for (const r of results) assert.ok(r.status === 200 || r.status === 400, `unexpected ${r.status}`);
  }
  assert.deepEqual(await invalidRows(), []);
});

test("a PUT for a missing command is a 404 inside the transaction", { skip }, async () => {
  assert.equal((await send("PUT", `${BASE}/missing`, { template: "x" })).status, 404);
});

test("changing a built-in to a taken name is refused and leaves the built-in", { skip }, async () => {
  await send("POST", BASE, { trigger: "usage", template: "my usage" });
  const change = () => send("PUT", `${BASE}/builtin:limits`, { trigger: "usage", template: "", actionId: "limits" });
  assert.equal((await change()).status, 409);
  assert.equal(await prisma.removedSlashCommand.count({ where: { actionId: "limits" } }), 0);
  await prisma.slashCommand.deleteMany({ where: { trigger: "usage" } });
  assert.equal((await change()).status, 200);
  assert.equal(await prisma.removedSlashCommand.count({ where: { actionId: "limits" } }), 1);
});
