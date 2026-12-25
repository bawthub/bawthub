import assert from "node:assert/strict";
import test from "node:test";
import { createSlashCommandRoutes, type SlashCommandDb } from "./slash-commands";

type Row = { id: string; trigger: string; template: string; actionId: string | null };

/** In-memory stand-in for the slashCommand delegate: enough for POST/PUT. */
function fixture(rows: Row[] = []) {
  const writes: Array<{ op: string; data: Record<string, unknown> }> = [];
  const slashCommand = {
    count: async () => rows.length,
    createMany: async () => ({ count: 0 }),
    findMany: async () => rows,
    aggregate: async () => ({ _max: { sortOrder: rows.length - 1 } }),
    findUnique: async ({ where }: { where: { id: string } }) => rows.find((r) => r.id === where.id) ?? null,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      writes.push({ op: "create", data });
      return { id: "new", ...data };
    },
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      writes.push({ op: "update", data });
      const row = rows.find((r) => r.id === where.id)!;
      Object.assign(row, data);
      return row;
    },
  };
  // The PUT binding check reads the row with SELECT … FOR UPDATE inside $transaction.
  const tx = {
    slashCommand,
    $queryRaw: async (_sql: TemplateStringsArray, id: string) => rows.filter((r) => r.id === id),
  };
  const $transaction = async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx);
  const app = createSlashCommandRoutes({ slashCommand, $transaction } as unknown as SlashCommandDb);
  return { app, writes, rows };
}

const send = (app: ReturnType<typeof fixture>["app"], method: string, path: string, body: unknown) =>
  app.request(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const BASE = "/api/preferences/slash-commands";

test("PUT rejects malformed JSON as a client error without writes", async () => {
  const { app, writes } = fixture();
  const response = await app.request(`${BASE}/p`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: "{",
  });
  assert.equal(response.status, 400);
  assert.deepEqual(writes, []);
});

test("POST rejects a command carrying both a prompt template and an action", async () => {
  const { app, writes } = fixture();
  const res = await send(app, "POST", BASE, { trigger: "all", template: "hidden prompt", actionId: "message-bots" });
  assert.equal(res.status, 400);
  assert.equal(writes.length, 0);
});

test("POST accepts an action-only command and a prompt-only command", async () => {
  const { app, writes } = fixture();
  assert.equal((await send(app, "POST", BASE, { trigger: "all", template: "", actionId: "message-bots" })).status, 201);
  assert.equal((await send(app, "POST", BASE, { trigger: "tail", template: "self tail" })).status, 201);
  assert.equal(writes.length, 2);
});

test("partial PUT cannot add an action on top of a stored prompt", async () => {
  const { app, writes } = fixture([{ id: "p", trigger: "tail", template: "self tail", actionId: null }]);
  const res = await send(app, "PUT", `${BASE}/p`, { actionId: "message-bots" });
  assert.equal(res.status, 400);
  assert.equal(writes.length, 0);
});

test("partial PUT cannot add a prompt behind a stored action", async () => {
  const { app, writes } = fixture([{ id: "a", trigger: "all", template: "", actionId: "message-bots" }]);
  const res = await send(app, "PUT", `${BASE}/a`, { template: "hidden prompt" });
  assert.equal(res.status, 400);
  assert.equal(writes.length, 0);
});

test("PUT switches kinds when the patch clears the other side", async () => {
  const { app, rows } = fixture([{ id: "p", trigger: "tail", template: "self tail", actionId: null }]);
  assert.equal((await send(app, "PUT", `${BASE}/p`, { template: "", actionId: "message-bots" })).status, 200);
  assert.deepEqual([rows[0].template, rows[0].actionId], ["", "message-bots"]);
  assert.equal((await send(app, "PUT", `${BASE}/p`, { template: "self tail", actionId: null })).status, 200);
  assert.deepEqual([rows[0].template, rows[0].actionId], ["self tail", null]);
});

test("PUT clearing the action without a prompt leaves an empty command and is rejected", async () => {
  const { app, writes } = fixture([{ id: "a", trigger: "all", template: "", actionId: "message-bots" }]);
  assert.equal((await send(app, "PUT", `${BASE}/a`, { actionId: null })).status, 400);
  assert.equal(writes.length, 0);
});

test("PUT that leaves the binding alone skips the binding check", async () => {
  const { app } = fixture([{ id: "a", trigger: "all", template: "", actionId: "message-bots" }]);
  assert.equal((await send(app, "PUT", `${BASE}/a`, { title: "Message all" })).status, 200);
});

test("GET coalesces initialization but still reads fresh command rows", async () => {
  let counts = 0;
  let reads = 0;
  const app = createSlashCommandRoutes({ slashCommand: {
    count: async () => { counts++; return 1; },
    findMany: async () => [{ id: `read-${++reads}` }],
  } } as unknown as SlashCommandDb);
  const results = await Promise.all([app.request(BASE), app.request(BASE)]);
  assert.ok(results.every(response => response.status === 200));
  assert.equal(counts, 1);
  assert.equal(reads, 2);
  await app.request(BASE);
  assert.equal(counts, 1);
  assert.equal(reads, 3);
});

test("GET retries initialization after a transient failure", async () => {
  let counts = 0;
  const app = createSlashCommandRoutes({ slashCommand: {
    count: async () => { if (++counts === 1) throw new Error("unavailable"); return 1; },
    findMany: async () => [],
  } } as unknown as SlashCommandDb);
  assert.equal((await app.request(BASE)).status, 500);
  assert.equal((await app.request(BASE)).status, 200);
  assert.equal(counts, 2);
});

test("GET in a house preview lists commands without adding the defaults", async (t) => {
  t.after(() => { delete process.env.BAWT_HOUSE_PREVIEW; });
  process.env.BAWT_HOUSE_PREVIEW = "on";
  const refuse = async () => { throw new Error("permission denied for table SlashCommand"); };
  const app = createSlashCommandRoutes({
    slashCommand: { count: async () => 0, createMany: refuse, findMany: async () => [] },
  } as unknown as SlashCommandDb);
  const res = await app.request(BASE);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { commands: [] });
});
