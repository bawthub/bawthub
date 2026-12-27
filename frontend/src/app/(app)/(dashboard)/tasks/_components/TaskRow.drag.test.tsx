import { mountTest } from "@/lib/testing/mountTest";
import assert from "node:assert/strict";
import test, { afterEach, mock } from "node:test";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ProjectTask } from "../projects/projectsView";

mock.module("./TaskDetailView.tsx", { defaultExport: () => null });
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
afterEach(() => client.clear());

const task = {
  id: "t1", shortId: "TASK-1", title: "First", status: "QUEUED", priority: "NONE", projectId: "p1", agentBotId: null,
  dependsOn: [], dependsOnIds: [], stepsTotal: 0, stepsDone: 0, position: 0,
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
} as unknown as ProjectTask;

for (const sortMode of ["manual", "recent"] as const) {
  test(`a project's row can be dragged to another project until it is opened (${sortMode} order)`, async (t) => {
    const { default: SortableTaskList } = await import("./SortableTaskList");
    t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
    const { host } = await mountTest(
      <QueryClientProvider client={client}><MemoryRouter>
        <SortableTaskList tasks={[task]} projectId="p1" sortMode={sortMode} />
      </MemoryRouter></QueryClientProvider>);
    const row = host.querySelector("[draggable='true']");
    assert.ok(row);
    assert.match(row.textContent ?? "", /First/);
    await act(async () => row.querySelector<HTMLElement>("[role='button']")!.click());
    assert.ok(!host.querySelector("[draggable='true']"), "a drag in an open row selects its text");
  });
}

// TASK-4335: a row whose task is gone offers nothing that would change it, until a read finds the task again.
test("a missing task's row can't be changed, dragged or sent; it still closes and copies", async (t) => {
  const { default: TaskRow } = await import("./TaskRow");
  const queries = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  t.after(() => queries.clear());
  let status = 404, menus = 0;
  t.mock.method(globalThis, "fetch", async (url: unknown) =>
    !String(url).includes("/tasks/t1") ? Response.json([]) : status === 200 ? Response.json(task) : Response.json({ error: "It broke" }, { status }));
  const { host } = await mountTest(
    <QueryClientProvider client={queries}><MemoryRouter>
      <TaskRow task={task} onOpenAppContextMenu={() => { menus += 1; }} />
    </MemoryRouter></QueryClientProvider>);
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
  const header = () => host.querySelector<HTMLElement>("div[role='button']")!;
  const pickers = () => [...header().querySelectorAll("button")].filter((b) => !b.title).map((b) => b.disabled);
  const rightClick = () => act(async () => { header().dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  const read = async (next: number) => {
    status = next;
    await act(async () => { await queries.invalidateQueries({ queryKey: ["task", "t1"] }); });
    await settle();
  };
  assert.deepEqual(pickers(), [false, false, false], "status, priority and project");

  await act(async () => header().click());
  await settle();
  assert.match(host.textContent!, /This task can’t be found/);
  assert.deepEqual(pickers(), [true, true, true]);
  await rightClick();
  assert.equal(menus, 0);
  assert.ok([...header().querySelectorAll("button")].filter((b) => b.title).every((b) => !b.disabled), "copying still works");

  await read(500);
  assert.match(host.textContent!, /This task couldn't be loaded/);
  assert.deepEqual(pickers(), [true, true, true]);

  await act(async () => header().click());
  assert.doesNotMatch(host.textContent!, /couldn't be loaded/, "the row closed");
  assert.deepEqual(pickers(), [true, true, true]);
  assert.ok(!host.querySelector("[draggable='true']"));

  await act(async () => header().click());
  await read(200);
  assert.deepEqual(pickers(), [false, false, false]);
  await rightClick();
  assert.equal(menus, 1);
});

// A menu or reason dialog opened before the task went missing has to be as harmless as its button.
test("menus already open when a task goes missing close and send nothing", async (t) => {
  const { default: TaskRow } = await import("./TaskRow");
  const { TaskSendMenu } = await import("../projects/TaskSendMenu");
  const queries = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  t.after(() => queries.clear());
  if (!globalThis.requestAnimationFrame) {
    globalThis.requestAnimationFrame = (run) => { run(0); return 0; };
    t.after(() => { delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame; });
  }
  let status = 200, closed = 0;
  const sent: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: unknown, init?: RequestInit) => {
    if (init?.method && init.method !== "GET") sent.push(`${init.method} ${String(url)} ${String(init.body)}`);
    if (!String(url).includes("/tasks/t1")) return Response.json([]);
    return status === 200 ? Response.json(task) : Response.json({ error: "Not found" }, { status });
  });
  const { host } = await mountTest(
    <QueryClientProvider client={queries}><MemoryRouter>
      <TaskRow task={task} />
      <TaskSendMenu menu={{ task, x: 0, y: 0 }} openProject={null} onMove={() => { sent.push("move"); }} onClose={() => { closed += 1; }} />
    </MemoryRouter></QueryClientProvider>);
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
  const header = host.querySelector<HTMLElement>("div[role='button']")!;
  const pickers = () => [...header.querySelectorAll("button")].filter((b) => !b.title);
  const read = async (next: number) => {
    status = next;
    await act(async () => { await queries.invalidateQueries({ queryKey: ["task", "t1"] }); });
    await settle();
  };
  const options = () => document.querySelectorAll("[role='option'], input[placeholder='Filter projects...']").length;
  await act(async () => header.click());
  await settle();

  for (const [index, name] of ["status", "priority", "project"].entries()) {
    await act(async () => pickers()[index].click());
    assert.ok(options() > 0, `${name} opened`);
    closed = 0;
    await read(404);
    assert.equal(options(), 0, `${name} closed`);
    assert.ok(closed > 0, "the right-click menu closed");
    await read(200);
    assert.equal(options(), 0, `${name} stays closed once the task is back`);
  }

  await act(async () => pickers()[0].click());
  const blocked = [...document.querySelectorAll<HTMLElement>("[role='option']")].find((o) => o.textContent === "Blocked")!;
  await act(async () => blocked.click());
  assert.ok(host.querySelector(".border-t"), "picking a status leaves the row open");
  const reason = document.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(reason, "Approve it");
    reason.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await read(404);
  assert.ok(reason.isConnected, "what was typed is still there");
  await act(async () => { reason.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
  await settle();
  assert.match(document.body.textContent!, /Couldn’t change TASK-1: This task can’t be found/);
  assert.deepEqual(sent, []);
});
