import assert from "node:assert/strict";
import { before, mock, test, type TestContext } from "node:test";
import { Hono } from "hono";
import type { Prisma, TaskStatus } from "@prisma/client";
import type { AppEnv } from "../lib/env";
import type { BotActionTasks } from "@/lib/botActionTasks";
import type { TurnTask } from "../lib/turnTasks";

const task = (n: number, status: TaskStatus, owner: string | null = "sample", archivedAt: Date | null = null) => ({
  id: `row-${n}`, shortId: `TASK-${n}`, title: `Title ${n}`, status, agentBotId: owner, archivedAt,
});
const rows = [
  task(9, "IN_PROGRESS", "other"), task(8, "IN_PROGRESS", "sample", new Date()),
  task(7, "DELETED"), task(6, "COMPLETED"), task(5, "WAITING"), task(4, "QUEUED"),
  task(3, "IN_PROGRESS"), task(2, "QUEUED", null), task(1, "IN_PROGRESS"),
];
const findMany = mock.fn(async (args: Prisma.AgentTaskFindManyArgs) => {
  const { agentBotId, archivedAt, status } = args.where!;
  assert.deepEqual(args.select, { id: true, shortId: true, title: true, status: true });
  assert.equal(args.take, 3);
  return rows.filter((row) => row.agentBotId === agentBotId && row.archivedAt === archivedAt && (
    typeof status === "string" ? row.status === status : Array.isArray(status?.in) && status.in.includes(row.status) && row.status !== status.not
  )).slice(0, args.take).map(project);
});
const findFirst = mock.fn(async (args: Prisma.AgentTaskFindFirstArgs) => {
  const { status, OR, archivedAt, shortId, id } = args.where!;
  assert.deepEqual(OR, [{ agentBotId: "sample" }, { agentBotId: null }]);
  const row = rows.find((row) => (row.shortId === shortId || row.id === id) && row.archivedAt === archivedAt &&
    (row.agentBotId === "sample" || row.agentBotId === null) && typeof status !== "string" && Array.isArray(status?.in) && status.in.includes(row.status));
  return row ? project(row) : null;
});
function project({ id, shortId, title, status }: typeof rows[number]) { return { id, shortId, title, status }; }
const turn = (ref: string, options?: Partial<TurnTask>): TurnTask => ({
  turn_id: `turn-${ref}`, bot_id: "sample", task_ref: ref, ended_at: null, started_at: null, source: "association", ...options,
});
const app = new Hono<AppEnv>();
before(async () => {
  mock.module("../lib/prisma", { namedExports: { prisma: { agentTask: { findMany, findFirst } } } });
  mock.module("../lib/llmUrl", { namedExports: { resolveLlmUrl: async () => "http://app.test" } });
  (await import("./task-fleet")).registerTaskFleetRoutes(app);
});

function turnResponse(input: string, turns: TurnTask[] | null, bot = "sample") {
  if (input === `http://app.test/v1/turn-logs?active_only=true&limit=16&bot_id=${bot}`) {
    return Response.json({ turns: turns?.filter((r) => r.task_ref !== "TASK-2" && r.ended_at === null)
      .map((r) => ({ id: r.turn_id, bot_id: r.bot_id })) ?? [] });
  }
  assert.equal(input, `http://app.test/v1/turn-tasks?hours=1&bot=${bot}`);
  return turns === null ? new Response(null, { status: 503 }) : Response.json({ turns });
}

function fixture(t: TestContext, turns: TurnTask[] | null, bot = "sample") {
  return t.mock.method(globalThis, "fetch", async (input: string) => turnResponse(input, turns, bot));
}
const read = async (bot = "sample") => (await (await app.request(`/api/tasks/fleet/assigned?bot=${bot}`)).json()) as BotActionTasks;

test("exact current link first, then bounded Doing before parked, without duplicates", async (t) => {
  const fetchMock = fixture(t, [turn("TASK-2", { source: "delivery" }), turn("TASK-4", { ended_at: "finished" }), turn("TASK-5", { source: "mutation" }), turn("task-03")]);
  const data = await read();
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.equal(data.turnLinkAvailable, true);
  assert.equal(data.current?.shortId, "TASK-3");
  assert.deepEqual(data.assigned.map(({ shortId, status }) => [shortId, status]), [["TASK-1", "IN_PROGRESS"], ["TASK-5", "WAITING"]]);
  assert.deepEqual(Object.keys(data.current!), ["id", "shortId", "title", "status"]);
});

test("another bot's turn and archived, deleted and foreign assignments never produce current rows", async (t) => {
  let turns = [turn("TASK-2", { bot_id: "other" })];
  t.mock.method(globalThis, "fetch", async (input: string) => turnResponse(input, turns));
  for (const ref of [null, "TASK-7", "TASK-8", "TASK-9"]) {
    turns = [turn("TASK-2", { bot_id: "other" }), ...(ref ? [turn(ref)] : [])];
    const data = await read();
    assert.equal(data.current, null);
    assert.deepEqual(data.assigned.map((r) => r.shortId), ["TASK-3", "TASK-1", "TASK-5"]);
  }
  turns = [turn("row-2", { source: "delivery" })];
  assert.equal((await read()).current?.shortId, "TASK-2", "an explicitly linked unassigned task is allowed");
});

test("upstream failure preserves assigned rows; an idle unassigned bot has a known empty result", async (t) => {
  const stub = fixture(t, null);
  const data = await read();
  assert.equal(stub.mock.callCount(), 2);
  assert.equal(data.turnLinkAvailable, false);
  assert.equal(data.assigned.length, 3);
  stub.mock.restore();
  fixture(t, [], "idle");
  assert.deepEqual(await read("idle"), { current: null, turnLinkAvailable: true, assigned: [] });
  assert.equal((await app.request("/api/tasks/fleet/assigned")).status, 400);
});
