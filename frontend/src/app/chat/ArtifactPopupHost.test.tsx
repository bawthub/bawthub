import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router-dom";
import { Window } from "happy-dom";

/**
 * TASK-4144: a Playground item opens over any page, from any link to it, and
 * Back, Escape or Close leaves the page (or the task under it) as it was.
 */
const window = new Window({ url: "http://localhost/home" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Node: { configurable: true, value: window.Node },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

// The viewer's own content is not under test; its close wiring is the real contract.
mock.module("@/lib/lazyImport", { defaultExport: () => function Viewer({ opened, onClosed, covered }: {
  opened: { artifact: { id: string } }; onClosed: () => void; covered: boolean;
}) {
  return <div data-viewer={opened.artifact.id} data-covered={covered}><button onClick={onClosed}>Close item</button></div>;
} });
mock.module("@/app/(app)/(dashboard)/tasks/_components/TaskModal", { defaultExport: ({ taskId, onClose }: { taskId: string; onClose: () => void }) =>
  <div data-viewport-overlay="" data-task={taskId}><button onClick={onClose}>Close task</button></div> });
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots: [] }) } });
const notices: string[] = [];
mock.module("@/lib/notifications/notify", { namedExports: { notify: { error: (text: string) => { notices.push(text); }, info: () => {}, success: () => {} } } });

const A = "pg_01JABCDEFGHJKMNPQRSTVWXYZ0";
const B = "pg_01JABCDEFGHJKMNPQRSTVWXYZ1";
const GONE = "pg_01JABCDEFGHJKMNPQRSTVWXYZ9";

let Host: typeof import("./ArtifactPopupHost").default;
let Tasks: typeof import("../tasks/GlobalTaskModal").default;
let Link: typeof import("@/lib/AppLink").default;
let RichMarkdown: typeof import("@/lib/MarkdownRenderer").RichMarkdown;
let tasks: typeof import("@/lib/useTaskModalStore").useTaskModalStore;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  Host = (await import("./ArtifactPopupHost")).default;
  Tasks = (await import("../tasks/GlobalTaskModal")).default;
  Link = (await import("@/lib/AppLink")).default;
  ({ RichMarkdown } = await import("@/lib/MarkdownRenderer"));
  tasks = (await import("@/lib/useTaskModalStore")).useTaskModalStore;
  ({ createRoot } = await import("react-dom/client"));
});

const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const viewer = () => document.querySelector<HTMLElement>("[data-viewer]");
const task = () => document.querySelector<HTMLElement>("[data-task]");
const press = async (el: Element | null | undefined) => { assert.ok(el); await act(async () => (el as HTMLElement).click()); await settle(); };
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text);
const back = async () => { await act(async () => window.history.back()); await settle(); };

async function mount(t: { after: (fn: () => Promise<void>) => void; mock: typeof mock }) {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const id = /playground\/(pg_\w+)\/open/.exec(String(input))?.[1];
    if (!id || id === GONE) return new Response("{}", { status: 404 });
    return Response.json({ artifact: { id, title: id, sender_bot_id: "examplebot" }, content_path: "/x" });
  });
  tasks.setState({ taskId: null });
  notices.length = 0;
  await act(async () => window.history.pushState(null, "", "/home?view=all"));
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient()}><BrowserRouter>
      <Link href={`/bots/playground?open=${A}`} id="a">A</Link>
      <Link href={`/bots/playground?open=${B}`} id="b">B</Link>
      <Link href={`/bots/playground?open=${GONE}`} id="gone">Gone</Link>
      <RichMarkdown content={`[From chat](/bots/playground?open=${B})`} />
      <Tasks /><Host />
    </BrowserRouter></QueryClientProvider>));
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  await settle();
}
const at = () => window.location.pathname + window.location.search;

test("three in a row from one page: each opens in place and closes back to it", async (t) => {
  await mount(t);
  const depth = window.history.length;
  for (const [link, id] of [["#a", A], ["#b", B], [".md-link", B]]) {
    await press(document.querySelector(link));
    assert.equal(viewer()?.dataset.viewer, id);
    assert.equal(at(), `/home?view=all&pgItem=${id}`);
    await press(button("Close item"));
    assert.ok(!viewer());
    assert.equal(at(), "/home?view=all");
  }
  assert.equal(window.history.length, depth + 1, "closing goes back instead of piling up entries");
});

test("Back closes it; a pasted address opens it and closing keeps the page", async (t) => {
  await mount(t);
  await press(document.querySelector("#a"));
  await back();
  assert.ok(!viewer());
  assert.equal(at(), "/home?view=all");

  await act(async () => { window.history.pushState(null, "", `/home?pgItem=${A}`); window.dispatchEvent(new window.PopStateEvent("popstate")); });
  await settle();
  assert.equal(viewer()?.dataset.viewer, A);
  await press(button("Close item"));
  assert.ok(!viewer());
  assert.equal(at(), "/home");
});

test("an item from a task returns to that task, even after another task in between", async (t) => {
  await mount(t);
  await act(async () => tasks.getState().openTask("TASK-1")); await settle();
  await press(document.querySelector("#a"));
  assert.equal(viewer()?.dataset.covered, "false");
  assert.ok(task()?.hasAttribute("data-under-artifact"), "the task steps under the item");

  await act(async () => tasks.getState().openTask("TASK-2")); await settle();
  assert.equal(task()?.dataset.task, "TASK-2");
  assert.equal(viewer()?.dataset.covered, "true");
  assert.ok(!task()?.hasAttribute("data-under-artifact"));

  await back();
  assert.equal(task()?.dataset.task, "TASK-1");
  assert.equal(viewer()?.dataset.covered, "false");
  await press(button("Close item"));
  assert.ok(!viewer());
  assert.equal(task()?.dataset.task, "TASK-1");
  await press(button("Close task"));
  assert.ok(!task());
  assert.equal(at(), "/home?view=all", "the item is not left in the page's address");
});

test("inside an item, its own task closes back to the item, and the task under it comes forward", async (t) => {
  await mount(t);
  await press(document.querySelector("#a"));
  await act(async () => tasks.getState().openTask("TASK-1")); await settle();
  await press(button("Close task"));
  assert.ok(!task());
  assert.equal(viewer()?.dataset.viewer, A);
  await press(button("Close item"));

  await act(async () => tasks.getState().openTask("TASK-1")); await settle();
  await press(document.querySelector("#a"));
  await act(async () => tasks.getState().openTask("TASK-1")); await settle();
  assert.ok(!viewer());
  assert.equal(task()?.dataset.task, "TASK-1");
});

test("a deleted item says so and leaves the page as it was", async (t) => {
  await mount(t);
  await press(document.querySelector("#gone"));
  assert.ok(!viewer());
  assert.deepEqual(notices, ["That Playground item is in Trash or was deleted."]);
  assert.equal(at(), "/home?view=all");
});

test("a floating panel hears an item opening; without a host the link navigates and the panel stays", async (t) => {
  const { openArtifactPopup, onArtifactPopupOpening } = await import("@/lib/openArtifactPopup");
  let closed = 0;
  t.after(onArtifactPopupOpening(() => { closed++; }));
  assert.equal(openArtifactPopup(A), false);
  assert.equal(closed, 0);
  await mount(t);
  await press(document.querySelector(".md-link"));
  assert.equal(closed, 1);
  assert.equal(viewer()?.dataset.viewer, B);
});
