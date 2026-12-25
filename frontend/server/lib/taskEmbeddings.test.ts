import assert from "node:assert/strict";
import test, { before, mock } from "node:test";

// The nudge queue against a stubbed database and embed service: which tasks
// are read, and what happens to them when a pass doesn't finish.

const reads: Array<string[] | "all"> = [];
const writes: string[] = [];
let stale: Array<{ id: string; title: string; description: null; response: null }> = [];
let embedUp = true;
let duringEmbed: (() => void) | null = null;
let nudge: (id: string) => void;

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

before(async () => {
  mock.module("./prisma", { namedExports: { prisma: {
    $queryRaw: async (_sql: TemplateStringsArray, ...values: Array<{ values?: unknown[] }>) => {
      const ids = values[0]?.values?.[0] as string[] | undefined;
      reads.push(ids ?? "all");
      return stale.filter((row) => !ids || ids.includes(row.id));
    },
    $executeRaw: async (_sql: TemplateStringsArray, ...values: unknown[]) => {
      const id = values[3] as string;
      writes.push(id);
      stale = stale.filter((row) => row.id !== id);
      return 1;
    },
  } } });
  mock.module("./embeddings", { namedExports: { embedTexts: async (texts: string[]) => {
    duringEmbed?.();
    duringEmbed = null;
    return embedUp ? texts.map(() => [0.5]) : null;
  } } });
  mock.module("./taskWrites/handler", { namedExports: { onAfterTaskWrite: () => () => {} } });
  const { nudgeTaskEmbeddings } = await import("./taskEmbeddings");
  nudge = (taskId) => nudgeTaskEmbeddings({ taskId, projectId: null, op: "update" });
});

const task = (id: string) => ({ id, title: id, description: null, response: null });

test("the first nudge checks every task once; later ones read only the changed task", async () => {
  stale = [task("old"), task("a")];
  nudge("a");
  await flush();
  assert.deepEqual(reads.splice(0), ["all", ["a"]]);
  assert.deepEqual(writes.splice(0), ["old", "a"]);

  stale = [task("b")];
  nudge("b");
  await flush();
  assert.deepEqual(reads.splice(0), [["b"]]);
  assert.deepEqual(writes.splice(0), ["b"]);
});

test("a task whose embedding failed is tried again with the next write", async () => {
  embedUp = false;
  stale = [task("a"), task("b")];
  nudge("a");
  await flush();
  assert.deepEqual([reads.splice(0), writes.splice(0)], [[["a"]], []]);

  embedUp = true;
  nudge("b");
  await flush();
  assert.deepEqual(reads.splice(0), [["a", "b"]]);
  assert.deepEqual(writes.splice(0), ["a", "b"]);
});

test("a write during a pass is checked again after it", async () => {
  stale = [task("a")];
  duringEmbed = () => nudge("a");
  nudge("a");
  await flush();
  assert.deepEqual(reads.splice(0), [["a"], ["a"]]);
  writes.length = 0;
});
