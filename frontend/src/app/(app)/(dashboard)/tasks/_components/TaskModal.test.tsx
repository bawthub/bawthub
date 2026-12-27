// TASK-4282: text held in one card's editor never follows the popup to another card.
import "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AgentTask } from "@/app/tasks/api";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import InlineEdit from "./InlineEdit";

const saves: string[] = [];
mock.module(new URL("./TaskDetailView.tsx", import.meta.url).href, {
  defaultExport: ({ task }: { task: AgentTask }) =>
    <InlineEdit value={task.title} placeholder="Task title" onSave={(text) => saves.push(`${task.id}: ${text}`)} />,
});

let TaskModal: typeof import("./TaskModal").default;
before(async () => { ({ default: TaskModal } = await import("./TaskModal")); });

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
const card = (id: string, title: string) => ({ id, shortId: id.toUpperCase(), title }) as AgentTask;

test("switching the open popup to a cached card drops the first card's held text and offers it back", async (t) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } });
  client.setQueryData(["task", "a"], card("a", "Card A"));
  client.setQueryData(["task", "b"], card("b", "Card B"));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); client.clear(); host.remove(); });
  const show = async (taskId: string) => {
    await act(async () => root.render(<QueryClientProvider client={client}><TaskModal taskId={taskId} onClose={() => {}} /></QueryClientProvider>));
    await settle();
  };
  const input = () => document.querySelector<HTMLInputElement>('input[placeholder="Task title"]');

  await show("a");
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Edit"]')!.click());
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input(), "mine for card A");
    input()!.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  client.setQueryData(["task", "a"], card("a", "Card A, renamed elsewhere"));
  await settle();
  await act(async () => input()!.blur());
  assert.equal(input()!.value, "mine for card A");

  await show("b");
  assert.ok(input() === null);
  assert.match(document.body.textContent!, /Card B/);
  assert.doesNotMatch(document.body.textContent!, /Save mine/);
  assert.deepEqual(saves, []);
  assert.equal(useNotificationStore.getState().notifications[0]?.action?.label, "Copy my text");
});

// TASK-4335: a deleted card is said at once; any other failure can be tried again.
test("a deleted card says so after one read; a failed one offers Retry", async (t) => {
  let status = 404, reads = 0;
  t.mock.method(globalThis, "fetch", async () => {
    reads += 1;
    return status === 200 ? Response.json(card("c", "Card C")) : Response.json({ error: "It broke" }, { status });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); client.clear(); host.remove(); });
  const show = async (taskId: string) => {
    await act(async () => root.render(<QueryClientProvider client={client}><TaskModal taskId={taskId} onClose={() => {}} /></QueryClientProvider>));
    await settle();
  };
  const retry = () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Retry");

  await show("gone");
  assert.match(document.body.textContent!, /This task can’t be found/);
  assert.equal(reads, 1);
  assert.ok(!retry());

  status = 500;
  await show("c");
  assert.match(document.body.textContent!, /This task couldn't be loaded.*It broke/);
  status = 200;
  await act(async () => retry()!.click());
  await settle();
  assert.match(document.body.textContent!, /Card C/);
  assert.doesNotMatch(document.body.textContent!, /couldn't be loaded/);

  status = 500;
  await act(async () => { await client.invalidateQueries({ queryKey: ["task", "c"] }); });
  await settle();
  assert.match(document.body.textContent!, /couldn't be refreshed. Showing the last loaded copy/);
  assert.match(document.body.textContent!, /Card C/);

  // Missing now, though a copy is cached: nothing left to edit, and typed text is handed back.
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Edit"]')!.click());
  await act(async () => {
    const input = document.querySelector<HTMLInputElement>('input[placeholder="Task title"]')!;
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "typed before it went");
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  useNotificationStore.getState().clear();
  status = 404;
  await act(async () => { await client.invalidateQueries({ queryKey: ["task", "c"] }); });
  await settle();
  assert.match(document.body.textContent!, /This task can’t be found/);
  assert.ok(!document.querySelector('input[placeholder="Task title"]'));
  assert.doesNotMatch(document.body.textContent!, /Card C/);
  assert.equal(useNotificationStore.getState().notifications[0]?.action?.label, "Copy my text");

  // A later failure says nothing about the task, so the old copy stays away until a read finds it.
  status = 500;
  await act(async () => { await client.invalidateQueries({ queryKey: ["task", "c"] }); });
  await settle();
  assert.match(document.body.textContent!, /This task couldn't be loaded.*It broke/);
  assert.doesNotMatch(document.body.textContent!, /Card C|last loaded copy/);
  status = 200;
  await act(async () => retry()!.click());
  await settle();
  assert.match(document.body.textContent!, /Card C/);
  assert.doesNotMatch(document.body.textContent!, /couldn't be|can’t be found/);
});
