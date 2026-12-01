import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import TaskFocusQuick, { QUICK_FOCUS_OP } from "./TaskFocusQuick";

const wrap = (node: React.ReactNode, client = new QueryClient()) => (
  <QueryClientProvider client={client}>{node}</QueryClientProvider>
);

test("an open unfocused task shows a one-click Focus; a focused one its rank; finished work nothing", () => {
  const open = renderToStaticMarkup(wrap(<TaskFocusQuick task={{ id: "a", shortId: "TASK-1", status: "QUEUED", focusRank: null }} />));
  assert.match(open, /aria-label="Focus TASK-1"/);
  const focused = renderToStaticMarkup(wrap(<TaskFocusQuick task={{ id: "a", shortId: "TASK-1", status: "QUEUED", focusRank: 4 }} />));
  assert.match(focused, />#4<\/button>/);
  assert.doesNotMatch(focused, /aria-label="Focus TASK-1"/);
  const done = renderToStaticMarkup(wrap(<TaskFocusQuick task={{ id: "a", shortId: "TASK-1", status: "COMPLETED", focusRank: null }} />));
  assert.equal(done, "");
});

test("Focus sends the bottom-of-order focus write and never reaches the row's own click", async () => {
  assert.deepEqual(QUICK_FOCUS_OP, { on: true, placement: "bottom" });
  const window = new Window({ url: "http://localhost/" });
  const saved = globalThis.fetch;
  const savedEvent = { Event: globalThis.Event, CustomEvent: globalThis.CustomEvent };
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: window },
    document: { configurable: true, value: window.document },
    navigator: { configurable: true, value: window.navigator },
    // A task write announces itself on window (timelineEvents): its events
    // must be the same DOM's.
    Event: { configurable: true, value: window.Event },
    CustomEvent: { configurable: true, value: window.CustomEvent },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  });
  const requests: { url: string; method?: string; body: unknown }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    requests.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ id: "a", shortId: "TASK-1", status: "QUEUED", focusRank: 7 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let rowClicks = 0;
  try {
    await act(async () => root.render(wrap(
      <div onClick={() => { rowClicks += 1; }}>
        <TaskFocusQuick task={{ id: "a", shortId: "TASK-1", status: "QUEUED", focusRank: null }} />
      </div>,
    )));
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="Focus TASK-1"]');
    assert.ok(button);
    await act(async () => button.click());
    for (let i = 0; i < 50 && !/#7/.test(host.textContent ?? ""); i += 1) {
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    }
    assert.equal(rowClicks, 0, "the row must not open");
    const patch = requests.find((r) => r.method === "PATCH");
    assert.ok(patch, "a PATCH was sent");
    assert.match(patch.url, /\/api\/tasks\/tasks\/a\b/);
    assert.deepEqual((patch.body as { focus: unknown }).focus, QUICK_FOCUS_OP);
    // The server's rank replaces the button.
    assert.ok(host.querySelector('button[aria-label="Focus TASK-1"]') === null);
    assert.match(host.textContent ?? "", /#7/);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    globalThis.fetch = saved;
    Object.defineProperties(globalThis, {
      Event: { configurable: true, value: savedEvent.Event },
      CustomEvent: { configurable: true, value: savedEvent.CustomEvent },
    });
    await window.happyDOM.close();
  }
});

test("#rank opens the focus list on the layer the caller asks for (Spotlight sits at z-[2000])", async () => {
  const window = new Window({ url: "http://localhost/", width: 390, height: 800 });
  const saved = globalThis.fetch;
  const savedHTMLElement = globalThis.HTMLElement;
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: window },
    document: { configurable: true, value: window.document },
    navigator: { configurable: true, value: window.navigator },
    HTMLElement: { configurable: true, value: window.HTMLElement },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  });
  globalThis.fetch = (async () => new Response(JSON.stringify({ tasks: [], total: 0 }), {
    status: 200, headers: { "content-type": "application/json" },
  })) as typeof fetch;
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  // No cache GC timer: it would hold the test process open for five minutes.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  try {
    await act(async () => root.render(wrap(
      <TaskFocusQuick task={{ id: "a", shortId: "TASK-1", status: "QUEUED", focusRank: 4 }} listZClassName="z-[2100]" />,
      client,
    )));
    const rank = host.querySelector<HTMLButtonElement>('button[aria-label="TASK-1 is focus #4; move it"]');
    assert.ok(rank);
    await act(async () => rank.click());
    const layer = document.body.querySelector(".z-\\[2100\\]");
    assert.ok(layer, "the focus list mounts on the requested layer");
    assert.ok(document.body.querySelector(".z-\\[1100\\]") === null, "not on the default layer under Spotlight");
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    globalThis.fetch = saved;
    Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: savedHTMLElement });
    await window.happyDOM.close();
  }
});
