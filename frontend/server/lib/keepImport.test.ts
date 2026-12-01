import assert from "node:assert/strict";
import test, { before, beforeEach, mock } from "node:test";

let importer: typeof import("./keepImport");
const receipts = new Map<string, { sourceId: string; textHash: string; taskId?: string }>();
const tasks: Array<{ id: string; shortId: string; title: string; status: string; planned: boolean; agentBotId: null }> = [];
let source: { id: string; account: string; noteName: string; noteTitle: string } | null = null;
const activities: unknown[] = [];
let failReceipt = false;
const prismaFake = {
  keepImportSource: {
    findUnique: async () => source,
    create: async ({ data }: { data: typeof source }) => { source = { ...data!, id: "source-1" }; return source; },
  },
  keepTaskImport: {
    findUnique: async ({ where }: { where: { sourceId_textHash: { sourceId: string; textHash: string } } }) =>
      receipts.get(where.sourceId_textHash.textHash) ?? null,
    createMany: async ({ data }: { data: Array<{ sourceId: string; textHash: string }> }) => {
      data.forEach((entry) => receipts.set(entry.textHash, entry)); return { count: data.length };
    },
    create: async ({ data }: { data: { sourceId: string; textHash: string; taskId: string } }) => {
      if (failReceipt) throw new Error("receipt insert failed");
      receipts.set(data.textHash, data); return data;
    },
  },
  agentTask: {
    findFirst: async () => tasks.at(-1) ?? null,
    create: async ({ data }: { data: { shortId: string; title: string; status: string; planned: boolean; agentBotId: null } }) => {
      const task = { id: `task-${tasks.length + 1}`, ...data };
      tasks.push(task); return task;
    },
  },
  agentActivity: { create: async ({ data }: { data: unknown }) => { activities.push(data); } },
  // The advisory locks return nothing useful; the TASK-N allocator reads the highest number.
  $queryRaw: async (sql: TemplateStringsArray) => sql.join("").includes("max(")
    ? [{ max: tasks.reduce((m, t) => Math.max(m, Number(t.shortId.slice(5))), 0) || null }]
    : [],
  $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
    const snapshot = { source, receipts: new Map(receipts), tasks: [...tasks], activities: [...activities] };
    try { return await run(prismaFake); }
    catch (e) {
      source = snapshot.source;
      receipts.clear(); snapshot.receipts.forEach((value, key) => receipts.set(key, value));
      tasks.splice(0, tasks.length, ...snapshot.tasks);
      activities.splice(0, activities.length, ...snapshot.activities);
      throw e;
    }
  },
};

before(async () => {
  mock.module("./prisma", { namedExports: { prisma: prismaFake } });
  mock.module("./llmUrl", { namedExports: { resolveLlmUrl: async () => "http://example.invalid" } });
  importer = await import("./keepImport");
});
beforeEach(() => { source = null; receipts.clear(); tasks.length = 0; activities.length = 0; failReceipt = false; });
const list = { name: "notes/a", title: "Test list", account: "operator@example.com", unchecked_items: [" loopy ", "loopy"] };

test("exact text hashes collapse duplicates, not different texts", () => {
  const items = importer.uniqueKeepItems([" loopy ", "loopy", "Loopy", "", "  "]);
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((item) => item.text), ["loopy", "Loopy"]);
  assert.equal(items[0].textHash, importer.keepTextHash("loopy"));
  assert.notEqual(items[0].textHash, items[1].textHash);
});

test("note resource validation blocks arbitrary upstream paths", async () => {
  await assert.rejects(importer.fetchKeepList("notes/a/../../admin"), /Invalid Keep note name/);
  await assert.rejects(importer.fetchKeepList("http://evil.invalid"), /Invalid Keep note name/);
});

test("select baselines old items, repeated sync does not create tasks", async () => {
  assert.equal((await importer.selectKeepSource(list)).baselined, 1);
  assert.equal(tasks.length, 0);
  assert.equal((await importer.syncKeepSource(list)).created, 0);
  assert.equal((await importer.syncKeepSource(list)).seen, 1);
  assert.equal(tasks.length, 0);
});

test("a new unique item creates one unassigned task and one receipt", async () => {
  await importer.selectKeepSource(list);
  const next = { ...list, unchecked_items: ["loopy", "new request", "new request"] };
  const result = await importer.syncKeepSource(next);
  assert.equal(result.created, 1);
  assert.equal(result.seen, 1);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, "new request");
  assert.equal(tasks[0].agentBotId, null);
  assert.equal(tasks[0].planned, false);
  assert.equal(tasks[0].status, "QUEUED");
  assert.equal(activities.length, 1);
  assert.equal((await importer.syncKeepSource(next)).created, 0);
  assert.equal(tasks.length, 1);
});

test("task and receipt roll back together if receipt insert fails", async () => {
  await importer.selectKeepSource(list);
  failReceipt = true;
  await assert.rejects(importer.syncKeepSource({ ...list, unchecked_items: ["new"] }), /receipt insert failed/);
  assert.equal(tasks.length, 0);
  assert.equal(receipts.size, 1); // baseline only
});

test("wrong source cannot import and cannot be silently replaced", async () => {
  await importer.selectKeepSource(list);
  await assert.rejects(importer.selectKeepSource({ ...list, name: "notes/b" }), /different Keep list/);
  await assert.rejects(importer.syncKeepSource({ ...list, name: "notes/b", unchecked_items: ["new"] }), /not selected/);
  assert.equal(tasks.length, 0);
});
