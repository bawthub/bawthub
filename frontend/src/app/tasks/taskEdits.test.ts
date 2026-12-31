import assert from "node:assert/strict";
import test from "node:test";
import { MutationObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import { PROJECT_LIST_QUERY, type AgentTask } from "@/app/tasks/api";
import { TASKS_GRID_QUERY_KEY, type AllTasksRow, type TasksGrid as Grid } from "@/app/(app)/(dashboard)/tasks/_components/useTasksGrid";
import { ARCHIVED_LANE, KANBAN_LANES, groupBoard } from "@/lib/taskBoard";
import { taskEditMutation, type TaskEdit } from "./taskEdits";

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
    const grid: Grid = { tasks: [done as unknown as AllTasksRow], total: 1, at: 1 };
    const task = { ...done } as unknown as AgentTask;
    client.setQueryData(TASKS_GRID_QUERY_KEY, grid);
    client.setQueryData(["task", "t1"], task);
    const errors: Array<[TaskEdit, string]> = [];
    const observer = new MutationObserver(client, taskEditMutation(client, (move, message) => errors.push([move, message])));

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

/** A client holding one card in every view, and a server the test answers by hand. */
function setup(card: Partial<AgentTask> = {}) {
  const task = {
    id: "t1", shortId: "TASK-1", title: "Old title", description: "Long text", status: "QUEUED", priority: "LOW",
    projectId: "p1", project: { id: "p1", name: "One", color: "red", icon: "a" }, agentBotId: null, imageUrls: ["/u/a"],
    focusRank: null, archivedAt: null, updatedAt: "2026-10-01T00:00:00.000Z", ...card,
  } as unknown as AgentTask;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  client.setQueryData(TASKS_GRID_QUERY_KEY, { tasks: [{ ...task, description: "Long…", stepsTotal: 2 } as unknown as AllTasksRow], total: 1, at: 1 });
  client.setQueryData(PROJECT_LIST_QUERY.queryKey, ["p1", "p2"].map((id) => ({ id, name: id, color: "red", icon: "a" })));
  client.setQueryData(["task", "TASK-1"], task);
  const answers: Array<(value: Response) => void> = [];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Promise<Response>((resolve) => answers.push(resolve))) as typeof fetch;
  const errors: string[] = [];
  return {
    client, task, answers, errors,
    edit: (edit: Omit<TaskEdit, "id">) => new MutationObserver(client, taskEditMutation(client, (_edit, message) => errors.push(message)))
      .mutate({ id: "t1", ...edit }).catch(() => undefined),
    /** The card as the lists (board, All Tasks, Projects) and the popup (opened by its short id) show it. */
    views: () => [
      client.getQueryData<Grid>(TASKS_GRID_QUERY_KEY)!.tasks[0],
      client.getQueryData<AgentTask>(["task", "TASK-1"])!,
    ] as AgentTask[],
    done: () => { globalThis.fetch = previousFetch; client.clear(); },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const ok = (task: object) => new Response(JSON.stringify(task), { status: 200 });
const refused = () => new Response(JSON.stringify({ error: "No" }), { status: 409 });

test("an edit shows in the lists and the popup at once, and the server's task replaces it without a refetch", async () => {
  const t = setup();
  try {
    const settled = t.edit({ status: "BLOCKED", blockedReason: "Approve it" });
    await tick();
    assert.deepEqual(t.views().map((v) => [v.status, v.blockedReason]), Array(2).fill(["BLOCKED", "Approve it"]));

    const updatedAt = "2026-10-02T00:00:00.000Z";
    t.answers[0](ok({ ...t.task, status: "BLOCKED", blockedReason: "Approve it", modelId: "m", description: "New long text", updatedAt }));
    await settled;
    assert.deepEqual(t.views().map((v) => [v.status, v.updatedAt]), Array(2).fill(["BLOCKED", updatedAt]));
    assert.deepEqual(t.views().map((v) => v.description), ["Long…", "New long text"], "the grid keeps its excerpt");
    assert.equal(t.client.getQueryCache().getAll().filter((q) => q.state.isInvalidated).length, 0);
    assert.equal(t.answers.length, 1);
  } finally { t.done(); }
});

test("a refused edit puts back only its own fields", async () => {
  const t = setup();
  try {
    const title = t.edit({ title: "New title" });
    await tick();
    const status = t.edit({ status: "IN_PROGRESS" });
    await tick();
    t.answers[1](refused());
    await status;
    assert.deepEqual(t.views().map((v) => [v.title, v.status]), Array(2).fill(["New title", "QUEUED"]));
    assert.deepEqual(t.errors, ["No"]);
    t.answers[0](ok({ ...t.task, title: "New title", updatedAt: "2026-10-02T00:00:00.000Z" }));
    await title;
    assert.deepEqual(t.views().map((v) => v.title), Array(2).fill("New title"));
  } finally { t.done(); }
});

test("the first of two edits to be saved leaves the second one showing", async () => {
  const t = setup();
  try {
    const title = t.edit({ title: "New title" });
    await tick();
    const status = t.edit({ status: "IN_PROGRESS" });
    await tick();
    t.answers[0](ok({ ...t.task, title: "New title", updatedAt: "2099-01-01T00:00:00.000Z" }));
    await title;
    assert.deepEqual(t.views().map((v) => v.status), Array(2).fill("IN_PROGRESS"));
    t.answers[1](ok({ ...t.task, title: "New title", status: "IN_PROGRESS", updatedAt: "2099-01-01T00:00:01.000Z" }));
    await status;
    assert.deepEqual(t.views().map((v) => [v.title, v.status]), Array(2).fill(["New title", "IN_PROGRESS"]));
  } finally { t.done(); }
});

test("a card a bot moved on after the save is not pulled back to the saved status", async () => {
  const t = setup();
  try {
    const settled = t.edit({ status: "IN_PROGRESS" });
    await tick();
    const newer = { ...t.task, status: "REVIEW", updatedAt: "2099-01-01T00:00:00.000Z" } as AgentTask;
    t.client.setQueryData(["task", "TASK-1"], newer);
    t.answers[0](ok({ ...t.task, status: "IN_PROGRESS", updatedAt: "2026-10-02T00:00:00.000Z" }));
    await settled;
    assert.equal(t.views()[1].status, "REVIEW");
  } finally { t.done(); }
});

test("changing the project shows its new name at once, and a refusal puts the old one back", async () => {
  const t = setup();
  const where = () => t.views().map((v) => [v.projectId, v.project?.name]);
  try {
    const moved = t.edit({ projectId: "p2" });
    await tick();
    assert.deepEqual(where(), Array(2).fill(["p2", "p2"]));
    t.answers[0](refused());
    await moved;
    assert.deepEqual(where(), Array(2).fill(["p1", "One"]));

    const unassigned = t.edit({ projectId: null });
    await tick();
    assert.deepEqual(where(), Array(2).fill([null, undefined]));
    t.answers[1](ok({ ...t.task, projectId: null, project: null }));
    await unassigned;
  } finally { t.done(); }
});

test("an added image shows at once; a removal waits for the server", async () => {
  const t = setup();
  try {
    const added = t.edit({ imageUrlsAdd: ["/u/b"] });
    await tick();
    assert.deepEqual(t.views()[1].imageUrls, ["/u/a", "/u/b"]);
    t.answers[0](ok({ ...t.task, imageUrls: ["/u/a", "/u/bot", "/u/b"] }));
    await added;
    assert.deepEqual(t.views()[1].imageUrls, ["/u/a", "/u/bot", "/u/b"], "the server's list includes others' additions");

    const removed = t.edit({ imageUrlsRemove: ["/u/a"] });
    await tick();
    assert.equal(t.views()[1].imageUrls.length, 3);
    t.answers[1](refused());
    await removed;
    assert.equal(t.views()[1].imageUrls.length, 3);
  } finally { t.done(); }
});

test("a refetch this edit cancelled runs again once it settles", async () => {
  const t = setup();
  try {
    let reads = 0;
    const stop = new QueryObserver(t.client, {
      queryKey: ["task", "TASK-1"], staleTime: Infinity,
      queryFn: () => { reads += 1; return new Promise<AgentTask>(() => {}); },
    }).subscribe(() => {});
    void t.client.invalidateQueries({ queryKey: ["task", "TASK-1"] });
    await tick();
    assert.equal(reads, 1);
    const settled = t.edit({ title: "New title" });
    await tick();
    t.answers[0](ok({ ...t.task, title: "New title" }));
    await settled;
    assert.equal(reads, 2);
    stop();
  } finally { t.done(); }
});

test("a label shows at once, keeps the card's others, and goes again if it is refused", async () => {
  const t = setup({ labels: ["phone"] });
  try {
    const settled = t.edit({ labelsAdd: ["Bot Idea"] });
    await tick();
    assert.deepEqual(t.views().map((v) => v.labels), Array(2).fill(["phone", "bot idea"]));
    t.answers[0](refused());
    await settled;
    assert.deepEqual(t.views().map((v) => v.labels), Array(2).fill(["phone"]));
  } finally { t.done(); }
});
