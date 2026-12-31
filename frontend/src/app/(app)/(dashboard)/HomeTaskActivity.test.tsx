import assert from "node:assert/strict";
import test, { after } from "node:test";
import { act, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { Window } from "happy-dom";
import { HomeTaskActivityCard } from "./HomeTaskActivity";
import type { TaskHomeReply } from "@/lib/taskHome";

const now = Date.parse("2026-11-15T01:00:00Z");
const task = {
  id: "t1", shortId: "TASK-1", title: "A long task title", status: "WAITING" as const,
  updatedAt: "2026-11-15T00:59:00Z", focused: true, summary: "App restart queued.",
  summaryLabel: "Waiting" as const,
};
const data: TaskHomeReply = {
  counts: { doing: 7, "needs-you": 2, blocked: 0 }, tasks: [task],
};
const props = { now, retry() {}, openTask() {} };
const client = new QueryClient({ defaultOptions: { queries: { enabled: false, gcTime: Infinity } } });
after(() => client.clear());
function Providers({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>;
}
const render = (extra: Partial<Parameters<typeof HomeTaskActivityCard>[0]>) =>
  renderToStaticMarkup(<Providers><HomeTaskActivityCard {...props} {...extra} /></Providers>);

test("card covers loading, empty, error and retained stale data", () => {
  assert.match(render({ pending: true }), /Loading task activity/);
  const empty = render({ data: { ...data, tasks: [] } });
  assert.doesNotMatch(empty, /Pinned focus|No tasks in focus|>Focus</);
  assert.match(empty, /No recent tasks/);
  assert.match(render({ error: true }), /Task activity is unavailable right now/);
  assert.match(render({ data, error: true }), /Showing the last loaded activity/);
  assert.match(render({ data, error: true }), /App restart queued/);
  assert.match(render({ error: true, refreshing: true }), /disabled=""[^>]*>Retrying/);
});

test("summary links carry explicit fleet-wide lane scopes", () => {
  const html = render({ data });
  for (const lane of ["doing", "needs-you", "blocked"]) {
    assert.ok(html.includes(`/tasks/board?view=kanban&amp;updated=all&amp;lane=${lane}`));
  }
  assert.match(html, /TASK-1/);
  assert.match(html, /A long task title/);
  assert.match(html, /App restart queued/);
  assert.match(html, /Focus/);
  assert.doesNotMatch(html, /Agent response edited|byte/);
  assert.match(html, /dateTime="2026-11-15T00:59:00Z"/);
});

test("focus appears once; live refresh replaces that task, and the shared modal/retry remain usable", async () => {
  const window = new Window();
  const keys = ["window", "document", "navigator", "IS_REACT_ACT_ENVIRONMENT"] as const;
  const previous = keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: window },
    document: { configurable: true, value: window.document },
    navigator: { configurable: true, value: window.navigator },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  const root = createRoot(host);
  const opened: string[] = [];
  let retries = 0;
  try {
    await act(async () => root.render(<Providers><HomeTaskActivityCard {...props}
      data={data} error openTask={(id) => opened.push(id)} retry={() => retries++} /></Providers>));
    const buttons = host.querySelectorAll("button");
    assert.equal(buttons.length, 2);
    await act(async () => { for (const button of buttons) button.click(); });
    assert.equal(retries, 1);
    assert.deepEqual(opened, ["t1"]);
    await act(async () => root.render(<Providers><HomeTaskActivityCard {...props}
      data={{ ...data, tasks: [{ ...task, summary: "Restart finished." }] }} /></Providers>));
    assert.equal(host.querySelectorAll("ol li").length, 1);
    assert.ok(host.textContent?.includes("Restart finished."));
    assert.ok(!host.textContent?.includes("App restart queued."));
  } finally {
    await act(async () => root.unmount());
    await window.happyDOM.close();
    keys.forEach((key, index) => {
      const descriptor = previous[index];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
});

test("only a task that came after opening fades in (TASK-4753)", () => {
  assert.doesNotMatch(render({ data }), /activity__latest/);
  assert.doesNotMatch(render({ data, openedWith: "t1" }), /activity__latest/);
  assert.match(render({ data, openedWith: "t0" }), /activity__latest/);
  assert.match(render({ data, openedWith: null }), /activity__latest/);
});
