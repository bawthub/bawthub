// TASK-4289: confirming a card's deletion sends it once, however often Yes is pressed.
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AgentTask } from "@/app/tasks/api";

mock.module(new URL("./taskModalTypography.css", import.meta.url).href, { namedExports: {} });
for (const section of ["TaskChangedFilesSection", "TaskConversationSection", "TaskReviewHistory", "ReviewPanel"])
  mock.module(new URL(`./${section}.tsx`, import.meta.url).href, { defaultExport: () => null });

let TaskDetailView: typeof import("./TaskDetailView").default;
before(async () => {
  Object.assign(globalThis, { Event: win.Event, requestAnimationFrame: (run: () => void) => setTimeout(run, 0), cancelAnimationFrame: clearTimeout });
  ({ default: TaskDetailView } = await import("./TaskDetailView"));
});

test("Yes can't delete the same card twice", async (t) => {
  let deletes = 0;
  let finish!: () => void;
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method !== "DELETE") return Response.json([]);
    deletes++;
    await new Promise<void>((resolve) => { finish = resolve; });
    return Response.json({ ok: true });
  });
  const task = {
    id: "task-1", shortId: "TASK-1", title: "Sample", status: "QUEUED", priority: "LOW",
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", steps: [], imageUrls: [],
  } as unknown as AgentTask;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); client.clear(); host.remove(); });
  await act(async () => root.render(
    <QueryClientProvider client={client}><MemoryRouter><TaskDetailView task={task} editable /></MemoryRouter></QueryClientProvider>));
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  await act(async () => button("Delete")!.click());
  await act(async () => button("Yes")!.click());
  await act(async () => button("Yes")!.click());
  assert.equal(deletes, 1);
  assert.equal(button("No")!.disabled, true);
  await act(async () => { finish(); });
  assert.ok(button("Yes") === undefined);
});
