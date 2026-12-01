import assert from "node:assert/strict";
import test from "node:test";
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import type { AgentTask } from "@/app/tasks/api";
import { TASKS_GRID_QUERY_KEY, type AllTasksRow } from "../_components/useTasksGrid";
import { ARCHIVED_LANE, KANBAN_LANES, groupBoard } from "@/lib/taskBoard";
import { moveTaskMutation, type MoveTask } from "./useMoveTask";

type Grid = { tasks: AllTasksRow[]; total: number };

const done = { id: "t1", shortId: "TASK-1", status: "COMPLETED", focusRank: null, archivedAt: null, updatedAt: "2026-10-01T00:00:00.000Z" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const laneIds = (grid: Grid | undefined, lane: string) =>
  groupBoard(grid?.tasks ?? [], [...KANBAN_LANES, ARCHIVED_LANE], "").get(lane)?.map((t) => t.shortId) ?? [];

test("a card's archive moves it out of Done at once, and a rejected PATCH puts the board and the popup back", async () => {
  const response = deferred<Response>();
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    requests.push({ url, init });
    return response.promise;
  }) as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  try {
    const grid: Grid = { tasks: [done as unknown as AllTasksRow], total: 1 };
    const task = { ...done } as unknown as AgentTask;
    client.setQueryData(TASKS_GRID_QUERY_KEY, grid);
    client.setQueryData(["task", "t1"], task);
    const errors: Array<[MoveTask, string]> = [];
    const observer = new MutationObserver(client, moveTaskMutation(client, (move, message) => errors.push([move, message])));

    const settled = observer.mutate({ id: "t1", shortId: "TASK-1", archived: true }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 0));

    assert.deepEqual(requests.map((r) => [r.url, r.init?.method, r.init?.body]), [["/api/tasks/tasks/t1", "PATCH", JSON.stringify({ archived: true })]]);
    const optimistic = client.getQueryData<Grid>(TASKS_GRID_QUERY_KEY);
    assert.deepEqual([laneIds(optimistic, "done"), laneIds(optimistic, "archived")], [[], ["TASK-1"]]);
    assert.equal(optimistic?.tasks[0].updatedAt, done.updatedAt, "archiving does not touch updatedAt");
    assert.ok(client.getQueryData<AgentTask>(["task", "t1"])?.archivedAt, "the open popup shows it archived");

    response.resolve(new Response(JSON.stringify({ error: "Only COMPLETED, FAILED, CANCELLED tasks can be archived (status is QUEUED)" }), { status: 400 }));
    await settled;

    assert.deepEqual(client.getQueryData(TASKS_GRID_QUERY_KEY), grid, "the board snaps back");
    assert.deepEqual(client.getQueryData(["task", "t1"]), task, "the popup snaps back");
    assert.deepEqual(laneIds(client.getQueryData<Grid>(TASKS_GRID_QUERY_KEY), "done"), ["TASK-1"]);
    assert.deepEqual(errors.map(([move, message]) => [move.shortId, message]), [
      ["TASK-1", "Only COMPLETED, FAILED, CANCELLED tasks can be archived (status is QUEUED)"],
    ]);
  } finally {
    globalThis.fetch = previousFetch;
    client.clear();
  }
});
