import assert from "node:assert/strict";
import { emitAppEvent } from "@/lib/appEvents";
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
  CustomEvent: { configurable: true, value: window.CustomEvent },
  requestAnimationFrame: { configurable: true, value: window.requestAnimationFrame.bind(window) },
  cancelAnimationFrame: { configurable: true, value: window.cancelAnimationFrame.bind(window) },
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
let Playground: typeof import("@/app/(app)/(dashboard)/playground/page").default;
let useOpenFrameLink: typeof import("@/app/(app)/(dashboard)/playground/useOpenFrameLink").useOpenFrameLink;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  Host = (await import("./ArtifactPopupHost")).default;
  Tasks = (await import("../tasks/GlobalTaskModal")).default;
  Link = (await import("@/lib/AppLink")).default;
  ({ RichMarkdown } = await import("@/lib/MarkdownRenderer"));
  tasks = (await import("@/lib/useTaskModalStore")).useTaskModalStore;
  Playground = (await import("@/app/(app)/(dashboard)/playground/page")).default;
  ({ useOpenFrameLink } = await import("@/app/(app)/(dashboard)/playground/useOpenFrameLink"));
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
    if (/playground\?/.test(String(input))) {
      const item = { id: A, title: "Listed", sender_bot_id: "examplebot", kind: "html", status: "opened", created_at: "2026-11-11T00:00:00Z",
        revision: 2, task_id: "TASK-7", card_state: "needs_you", approved_revisions: [1] };
      return Response.json({ items: [item], unread: 0, senders: ["examplebot"], matching_ids: [A] });
    }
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
      <Link href={`/media/playground?open=${A}`} id="a">A</Link>
      <Link href={`/media/playground?open=${B}`} id="b">B</Link>
      <Link href={`/media/playground?open=${GONE}`} id="gone">Gone</Link>
      <RichMarkdown content={`[From chat](/media/playground?open=${B})`} />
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

test("one tap closes an item whose page added steps to the browser's history (TASK-4273)", async (t) => {
  await mount(t);
  await press(document.querySelector("#a"));
  // A framed page's steps: the history grows, and going back undoes those first without the outer page hearing.
  const length = window.history.length;
  const grown = t.mock.getter(window.history, "length", () => length + 2);
  const go = t.mock.method(window.history, "go", () => {});
  await press(button("Close item"));
  assert.ok(!viewer());
  assert.equal(at(), "/home?view=all");
  assert.equal(go.mock.callCount(), 0);
  go.mock.restore(); grown.mock.restore();
  await back();
  assert.ok(!viewer(), "Back never brings it back");
  await press(document.querySelector("#a"));
  assert.equal(viewer()?.dataset.viewer, A, "and it opens again");
  await press(button("Close item"));
  assert.ok(!viewer());
  assert.equal(at(), "/home?view=all");
});

test("Close hides the item even when the browser doesn't step back, and it can be opened again", async (t) => {
  await mount(t);
  await press(document.querySelector("#a"));
  const go = t.mock.method(window.history, "go", () => {});
  await press(button("Close item"));
  assert.ok(!viewer());
  go.mock.restore();
  await press(document.querySelector("#a"));
  assert.equal(viewer()?.dataset.viewer, A);
  await press(button("Close item"));
  assert.ok(!viewer());
  assert.equal(at(), "/home?view=all");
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

/** The Playground page itself, and a link pressed inside an open item. */
async function mountPlayground(t: Parameters<typeof mount>[0], address: string) {
  await mount(t);
  await act(async () => window.history.pushState(null, "", address));
  let follow: (href: string) => void = () => {};
  function Page() {
    const open = useOpenFrameLink();
    follow = (href) => open(href, null);
    return <Playground />;
  }
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <QueryClientProvider client={new QueryClient()}><BrowserRouter><Page /><Tasks /><Host /></BrowserRouter></QueryClientProvider>));
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  await settle();
  return { row: () => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Listed")),
    follow: async (href: string) => { await act(async () => follow(href)); await settle(); } };
}

test("an item opened from the Playground list closes on Back, and the list stays (TASK-4276)", async (t) => {
  const { row } = await mountPlayground(t, "/media/playground");
  await press(row());
  assert.equal(at(), `/media/playground?pgItem=${A}`);
  assert.equal(viewer()?.dataset.viewer, A);
  await back();
  assert.equal(at(), "/media/playground");
  assert.ok(!viewer());
});

test("a Playground row names its task and state, and follows the card live (TASK-4484)", async (t) => {
  const { row } = await mountPlayground(t, "/media/playground");
  const status = () => document.querySelector("[data-testid=playground-row-status]")?.textContent;
  assert.equal(status(), "Needs you", "approving v1 doesn't approve v2");
  const change = async (status: string) => {
    await act(async () => { emitAppEvent("app:task-changed", { _type: "task_changed", task_ids: ["card"], blocked_count_at: 1, rows: [{ id: "card", shortId: "TASK-7", status, checkLinks: [] }] }); });
    await settle();
  };
  await change("IN_PROGRESS"); assert.equal(status(), "");
  await change("COMPLETED"); assert.equal(status(), "Done");

  await press(row()?.closest("li")?.querySelector("[data-task-link]"));
  assert.equal(task()?.dataset.task, "TASK-7");
  await press(button("Close task"));
  await press(document.querySelector("[aria-label='More actions for Listed']"));
  assert.deepEqual([...document.querySelectorAll("[role=menuitem]")].map((entry) => entry.textContent), ["Archive", "Mark unread", "Delete"]);
});

test("a link to one Playground item opens it on the page; Close leaves the plain list", async (t) => {
  await mountPlayground(t, `/media/playground?open=${B}`);
  assert.equal(viewer()?.dataset.viewer, B);
  await press(button("Close item"));
  assert.ok(!viewer());
  assert.equal(at(), "/media/playground");
});

test("a link inside an item opens as it would in a chat (TASK-4276)", async (t) => {
  const { follow } = await mountPlayground(t, `/media/playground?pgItem=${A}`);
  const tabs = t.mock.method(window, "open", () => null);
  const pressing = (userActivation: unknown) => Object.defineProperty(navigator, "userActivation", { configurable: true, value: userActivation });
  t.after(() => { Reflect.deleteProperty(navigator, "userActivation"); });
  for (const idle of [undefined, { isActive: false }]) {
    pressing(idle);
    await follow("https://example.org/a");
    await follow("http://localhost/ops?tab=jobs");
  }
  assert.equal(tabs.mock.callCount(), 0, "a page can't open anything by itself");
  assert.equal(viewer()?.dataset.viewer, A);
  pressing({ isActive: true });
  await follow("https://example.org/a");
  assert.deepEqual(tabs.mock.calls[0]?.arguments, ["https://example.org/a", "_blank", "noopener,noreferrer"]);
  await follow("javascript:alert(1)");
  assert.equal(tabs.mock.callCount(), 1);
  assert.equal(viewer()?.dataset.viewer, A, "the item stays");
  await follow(`http://localhost/media/playground?open=${B}`);
  assert.equal(viewer()?.dataset.viewer, B);
  await follow("http://localhost/tasks?taskModal=TASK-7");
  assert.equal(task()?.dataset.task, "TASK-7");
  await press(button("Close task"));
  await follow("http://localhost/ops?tab=jobs");
  assert.equal(at(), "/ops?tab=jobs");
  await back();
  assert.equal(viewer()?.dataset.viewer, B, "Back returns to the item");
});
