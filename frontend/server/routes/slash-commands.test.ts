import assert from "node:assert/strict";
import test from "node:test";
import { createSlashCommandRoutes, type SlashCommandDb } from "./slash-commands";

type Row = { id: string; trigger: string; template: string; actionId: string | null };

/** In-memory stand-in for the slashCommand delegate: enough for POST/PUT. */
function fixture(rows: Row[] = [], ready: () => Promise<void> = async () => {}) {
  const removed: string[] = [];
  const removedSlashCommand = {
    findMany: async () => removed.map((actionId) => ({ actionId })),
    createMany: async ({ data }: { data: { actionId: string }[] }) => { removed.push(...data.map((row) => row.actionId)); },
  };
  const writes: Array<{ op: string; data: Record<string, unknown> }> = [];
  const slashCommand = {
    findMany: async () => rows,
    aggregate: async () => ({ _max: { sortOrder: rows.length - 1 } }),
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
    slashCommand, removedSlashCommand,
    $queryRaw: async (_sql: TemplateStringsArray, id: string) => rows.filter((r) => r.id === id),
  };
  const $transaction = async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx);
  const app = createSlashCommandRoutes({ slashCommand, removedSlashCommand, $transaction } as unknown as SlashCommandDb, ready);
  return { app, writes, rows, removed };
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

test("GET returns the saved commands and the built-ins that are gone", async () => {
  const { app, rows, removed } = fixture([{ id: "a", trigger: "mine", template: "hi", actionId: null }]);
  removed.push("tail");
  assert.deepEqual(await (await app.request(BASE)).json(), { commands: rows, removed: ["tail"] });
});

test("nothing is read or written until the built-ins have moved, and a failure is retried", async () => {
  let tries = 0;
  const { app, writes } = fixture([], async () => { if (++tries < 3) throw new Error("unavailable"); });
  assert.equal((await app.request(BASE)).status, 503);
  assert.equal((await send(app, "POST", BASE, { trigger: "x", template: "x" })).status, 503);
  assert.equal(writes.length, 0);
  assert.equal((await app.request(BASE)).status, 200);
});

test("changing a built-in saves a copy and retires the original", async () => {
  const { app, writes, removed } = fixture();
  const res = await send(app, "PUT", `${BASE}/builtin:limits`, { trigger: "usage", title: "Usage", template: "", actionId: "limits" });
  assert.equal(res.status, 200);
  assert.deepEqual(removed, ["limits"]);
  assert.deepEqual([writes[0].op, writes[0].data.trigger, writes[0].data.actionId], ["create", "usage", "limits"]);
});

test("a changed prompt built-in keeps the arguments it asks for", async () => {
  const { app, writes } = fixture();
  await send(app, "PUT", `${BASE}/builtin:forward`, { trigger: "relay", template: "self fwd" });
  assert.deepEqual((writes[0].data.args as { name: string }[]).map((arg) => arg.name), ["bot", "N"]);
});

test("a built-in changed into something invalid stays as it was", async () => {
  const { app, writes, removed } = fixture();
  assert.equal((await send(app, "PUT", `${BASE}/builtin:limits`, { trigger: "usage", template: "" })).status, 400);
  assert.equal((await send(app, "PUT", `${BASE}/builtin:nope`, { trigger: "x", template: "x" })).status, 404);
  assert.deepEqual([writes, removed], [[], []]);
});

test("deleting a built-in only records that it is gone", async () => {
  const { app, writes, removed } = fixture();
  assert.equal((await app.request(`${BASE}/builtin:wakeups`, { method: "DELETE" })).status, 200);
  assert.equal((await app.request(`${BASE}/builtin:nope`, { method: "DELETE" })).status, 404);
  assert.deepEqual([writes, removed], [[], ["wakeups"]]);
});
