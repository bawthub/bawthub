import { mountTest } from "@/lib/testing/mountTest";
import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import AllTasksGrid from "./AllTasksGrid";

test("a task list that didn't load can be tried again", async (t) => {
  let up = false;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) =>
    !up && String(input).includes("/tasks") ? new Response(null, { status: 503 })
      : Response.json({ tasks: [], projects: [], data: [], bots: [] }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(() => client.clear());
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  const { host } = await mountTest(<QueryClientProvider client={client}><MemoryRouter><AllTasksGrid /></MemoryRouter></QueryClientProvider>);
  await settle();
  assert.match(host.textContent ?? "", /Couldn’t load tasks/);
  up = true;
  await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Retry")!.click());
  await settle();
  assert.doesNotMatch(host.textContent ?? "", /Couldn’t load tasks/);
});
