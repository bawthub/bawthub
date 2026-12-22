import assert from "node:assert/strict";
import test, { before, beforeEach, mock, type TestContext } from "node:test";
import React, { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { Window } from "happy-dom";

/**
 * TASK-3646: the Feedback button saves one line to the feedback list with its
 * page; no task card. "See list" shows the list, this page's items counted.
 */
const window = new Window({ url: "http://localhost/tasks/TASK-12" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  HTMLTextAreaElement: { configurable: true, value: window.HTMLTextAreaElement },
  Event: { configurable: true, value: window.Event },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  FileReader: { configurable: true, value: window.FileReader },
  ResizeObserver: { configurable: true, value: window.ResizeObserver },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
mock.module("@/lib/ui", { namedExports: {
  Textarea: ({ autoGrow: _a, minRows: _b, maxRows: _c, ref, ...props }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { autoGrow: boolean; minRows: number; maxRows: number; ref?: React.Ref<HTMLTextAreaElement> }) => { void _a; void _b; void _c; return <textarea ref={ref} {...props} />; },
} });

const row = (over: Record<string, unknown>) => ({
  id: "fb-x", text: "x", status: "open", fixNote: null, fixedBy: null, fixedAt: null, doneAt: null, page: "/tasks",
  subjectKind: null, subjectScope: null, subjectId: null, subjectLabel: null, rating: null, imageAssetId: null,
  details: null, botSlug: null, userId: "viewer", createdAt: "2026-12-20T10:00:00.000Z", ...over,
});
const ITEMS = [
  row({ id: "fb-1", text: "Board column too narrow", page: "/tasks/TASK-12" }),
  row({ id: "fb-2", text: "Fixed thing", page: "/tasks", status: "fixed", fixNote: "Widened it", fixedBy: "examplebot" }),
  row({ id: "fb-3", text: "Chat item", page: "/chat" }),
  row({ id: "fb-4", text: "Old one", page: "/tasks", status: "done" }),
];

let FeedbackDialog: typeof import("./FeedbackDialog").default;
let pageLabel: typeof import("./FeedbackDialog").pageLabel;
let appActions: typeof import("../appActions/appActionStore");
let store: typeof import("../feedback/feedbackStore");
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ default: FeedbackDialog, pageLabel } = await import("./FeedbackDialog"));
  appActions = await import("../appActions/appActionStore");
  store = await import("../feedback/feedbackStore");
  ({ createRoot } = await import("react-dom/client"));
});
beforeEach(() => {
  appActions.useAppActionStore.setState({ feedback: null });
  store.useFeedbackStore.setState({ items: null, error: null });
  document.body.innerHTML = "";
});

const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const button = (text: string) => {
  const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.trim() === text);
  assert.ok(b, `Missing button: ${text}`); return b;
};

async function mount(t: TestContext) {
  const requests: { url: string; method: string; body?: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    requests.push({ url, method, body });
    if (url === "/api/feedback" && method === "GET") return Response.json({ items: ITEMS });
    if (url === "/api/feedback" && method === "POST") return Response.json({ item: row({ id: "fb-new", text: body?.text, page: body?.page, createdAt: "2026-12-21T10:00:00.000Z" }) }, { status: 201 });
    if (url === "/api/feedback/fb-2" && method === "PATCH") return Response.json({ item: { ...ITEMS[1], status: body?.status } });
    throw new Error(`Unmocked request: ${method} ${url}`);
  });
  const host = document.createElement("div"); document.body.append(host);
  await act(async () => createRoot(host).render(<MemoryRouter initialEntries={["/tasks/TASK-12"]}><FeedbackDialog /></MemoryRouter>));
  await act(async () => appActions.runAppAction("feedback")); await flush();
  return requests;
}

async function type(text: string) {
  const ta = document.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(ta, text);
    ta.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
}

test("Save posts one line with the page, no task", async (t) => {
  const requests = await mount(t);
  assert.ok(document.body.textContent?.includes("Tasks › TASK-12"));
  await type("Review column is too narrow");
  await act(async () => button("Save").click()); await flush();
  const post = requests.find((r) => r.method === "POST");
  assert.deepEqual(post, { url: "/api/feedback", method: "POST", body: { text: "Review column is too narrow", page: "/tasks/TASK-12", imageAssetId: null } });
  assert.ok(!requests.some((r) => r.url.startsWith("/api/tasks")), "no task card");
  assert.equal(appActions.useAppActionStore.getState().feedback, null, "closes after saving");
  assert.equal(store.useFeedbackStore.getState().items?.[0].id, "fb-new", "the new item is in the list");
});

test("See list counts open items on this page and shows Look again", async (t) => {
  await mount(t);
  // fb-1 on this page; fb-2 is on /tasks, a parent, so not "here".
  await act(async () => button("See list (1 here)").click());
  assert.ok(button("👀 Look again · 1"));
  assert.ok(button("This page · 1"));
  assert.ok(button("All · 3"), "done items hidden");
  await act(async () => button("👀 Look again · 1").click());
  assert.ok(document.body.textContent?.includes("examplebot: Widened it"));
  await act(async () => button("✓ Looks good").click()); await flush();
  assert.equal(store.useFeedbackStore.getState().items?.find((i) => i.id === "fb-2")?.status, "done");
});

test("page labels", () => {
  assert.equal(pageLabel("/"), "Home");
  assert.equal(pageLabel("/tasks/TASK-3639"), "Tasks › TASK-3639");
  assert.equal(pageLabel("/avatar?x=1"), "Avatar");
});
