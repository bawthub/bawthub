// TASK-3403: every bot-naming column in schema.prisma is classified, so a new
// one can't silently leave a deleted bot's rows behind.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, mock, test } from "node:test";

const published: string[][] = [];
mock.module("./taskWrites/publish", { namedExports: {
  publishProjectChanged: async (ids: Set<string>) => { if (ids.size) published.push(["project", ...ids]); },
  publishTaskChanged: async (ids: Set<string>) => { published.push(["task", ...ids]); },
} });
mock.module("./taskWrites/taskChange", { namedExports: { readTaskChange: async () => null } });
let BOT_COLUMNS: typeof import("./deletedBotRows").BOT_COLUMNS;
let HANDLED_COLUMNS: typeof import("./deletedBotRows").HANDLED_COLUMNS;
let removeDeletedBotRows: typeof import("./deletedBotRows").removeDeletedBotRows;
before(async () => { ({ BOT_COLUMNS, HANDLED_COLUMNS, removeDeletedBotRows } = await import("./deletedBotRows")); });

const schema = readFileSync(new URL("../../prisma/schema.prisma", import.meta.url), "utf8");

/** String columns whose name says they hold a bot slug or a (bot) actor id. */
function botNamingColumns(): string[] {
  const found: string[] = [];
  let model: string | null = null;
  for (const line of schema.split("\n")) {
    const open = /^model (\w+) \{/.exec(line);
    if (open) { model = open[1]; continue; }
    if (/^\}/.test(line)) { model = null; continue; }
    const field = /^\s+(\w+)\s+String\??(\s|$)/.exec(line);
    if (model && field && /bot|actorId/i.test(field[1])) found.push(`${model}.${field[1]}`);
  }
  return found.sort();
}

test("every bot-naming column in the schema is classified", () => {
  const columns = botNamingColumns();
  assert.ok(columns.includes("BotReplyNotification.botId"), "the scan finds known columns");
  const unclassified = columns.filter((c) => !(c in BOT_COLUMNS));
  assert.deepEqual(unclassified, [],
    "classify these in BOT_COLUMNS (server/lib/deletedBotRows.ts): delete, detach or keep");
  const stale = Object.keys(BOT_COLUMNS).filter((c) => !columns.includes(c));
  assert.deepEqual(stale, [], "BOT_COLUMNS names columns the schema no longer has");
});

test("every delete/detach column has a step, and no keep column does", () => {
  const acted = Object.entries(BOT_COLUMNS).filter(([, a]) => a !== "keep").map(([c]) => c).sort();
  assert.deepEqual([...HANDLED_COLUMNS].sort(), acted);
});

test("open boards are told which cards and projects lost their bot", async () => {
  const card = { id: "card-1", status: "IN_PROGRESS", projectId: null };
  const none = { deleteMany: async () => ({ count: 0 }), updateMany: async () => ({ count: 0 }), findMany: async () => [], create: async () => ({}) };
  const tx = new Proxy({
    agentProject: { ...none, findMany: async () => [{ id: "project-1" }], updateMany: async () => ({ count: 1 }) },
    agentTask: { ...none, findMany: async () => [card], updateMany: async () => ({ count: 1 }) },
    $queryRaw: async (sql: TemplateStringsArray) =>
      sql.join("").includes('"coordinatorBotId"') ? [{ id: "card-2" }] : [{ present: true }],
    $executeRaw: async () => 0,
  } as Record<string, unknown>, { get: (known, key: string) => known[key] ?? none });
  const removed = await removeDeletedBotRows({ $transaction: (async (fn: (t: unknown) => unknown) => fn(tx)) as never }, "gone", new Date());
  assert.deepEqual(removed, { "AgentProject.agentBotId": 1, "AgentTask.agentBotId": 1, "AgentTask.coordinatorBotId": 1 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(published, [["project", "project-1"], ["task", "card-2", "card-1"]]);
});
