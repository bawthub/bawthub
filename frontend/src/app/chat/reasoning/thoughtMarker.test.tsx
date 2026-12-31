// TASK-3962: in Auto a thought that has been read folds to one faint line, and
// the reader can reopen each one on its own.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const win = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  localStorage: { configurable: true, value: win.localStorage },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  Element: { configurable: true, value: win.Element },
  Node: { configurable: true, value: win.Node },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
after(() => { client.clear(); win.close(); });

type PaneProps = React.ComponentProps<typeof import("./ReasoningPane").ReasoningPane>;
const auto = { botId: "sample-bot", runStreaming: false, tuckAway: true, marker: true } as const;

async function mount() {
  const { createRoot } = await import("react-dom/client");
  const { ReasoningPane } = await import("./ReasoningPane");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  return {
    host,
    rows: () => [...host.querySelectorAll<HTMLElement>("[data-thought-row]")],
    states: () => [...host.querySelectorAll<HTMLElement>("[data-thought-row]")].map((row) => row.getAttribute("aria-expanded") === "true"),
    render: (...panes: PaneProps[]) => act(async () => root.render(
      <QueryClientProvider client={client}>{panes.map((pane) => <ReasoningPane key={`${pane.turnKey}:${pane.index}`} {...pane} />)}</QueryClientProvider>,
    )),
    close: () => act(async () => root.unmount()),
  };
}
const click = (el: HTMLElement) => act(async () => el.click());
const same = "I need to check the folder before I change anything";

test("each thought from history folds to its own line, with no preview and no made-up time", async () => {
  const ui = await mount();
  const panes = [0, 1].map((index) => ({ ...auto, turnKey: "history", index, reasoning: `${same}: part ${index}` }));
  await ui.render(...panes);
  assert.deepEqual(ui.rows().map((row) => row.textContent), ["Thought", "Thought"]);
  await click(ui.rows()[1]);
  assert.deepEqual(ui.states(), [false, true]);
  assert.equal(ui.rows()[1].textContent, "Thought");
  assert.ok(ui.host.textContent!.includes("part 1") && !ui.host.textContent!.includes("part 0"));
  const anchors = [...ui.host.querySelectorAll<HTMLElement>("[data-scroll-anchor]")].map((el) => el.dataset.scrollAnchor);
  assert.equal(new Set(anchors).size, 2);
  await ui.close();
});

test("a reopened thought stays open when its row unmounts and returns, until it is closed", async () => {
  const pane = { ...auto, turnKey: "remount", index: 0, reasoning: same };
  let ui = await mount();
  await ui.render(pane);
  await click(ui.rows()[0]);
  await ui.close();
  ui = await mount();
  await ui.render(pane, { ...pane, index: 1 }, { ...pane, turnKey: "another reply" });
  assert.deepEqual(ui.states(), [true, false, false]);
  await click(ui.rows()[0]);
  await ui.close();
  ui = await mount();
  await ui.render(pane);
  assert.deepEqual(ui.states(), [false]);
  await ui.close();
});

test("a thought watched live keeps its reading time, then folds to a line with its time", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_000_000 });
  const ui = await mount();
  const pane = { ...auto, turnKey: "live", index: 0, reasoning: same };
  await ui.render({ ...pane, runStreaming: true });
  await act(async () => t.mock.timers.tick(2_000));
  await ui.render(pane);
  assert.equal(ui.rows()[0].dataset.thoughtRow, "settled");
  assert.ok(ui.host.textContent!.includes(same));
  await act(async () => t.mock.timers.tick(15_000));
  assert.equal(ui.rows()[0].dataset.thoughtRow, "marker");
  assert.equal(ui.rows()[0].textContent, "Thought · 2 s");
  await ui.close();
});

test("with fold-at-end on, the end of the reply folds a thought still in its reading time", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_000_000 });
  const ui = await mount();
  const pane = { ...auto, turnKey: "fold-at-end", index: 0, reasoning: same, foldAtEnd: true };
  await ui.render({ ...pane, turnStreaming: true, runStreaming: true });
  await act(async () => t.mock.timers.tick(2_000));
  await ui.render({ ...pane, turnStreaming: true });
  assert.equal(ui.rows()[0].dataset.thoughtRow, "settled", "the reply is still being written");
  await ui.render({ ...pane, turnStreaming: false });
  assert.equal(ui.rows()[0].dataset.thoughtRow, "marker");
  await ui.close();
});

test("a thought whose row is rebuilt as it finishes still gets its reading time", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_000_000 });
  const pane = { ...auto, turnKey: "rebuilt", index: 0, reasoning: same };
  let ui = await mount();
  await ui.render({ ...pane, runStreaming: true });
  await ui.close();
  ui = await mount();
  await ui.render(pane);
  assert.equal(ui.rows()[0].dataset.thoughtRow, "settled");
  assert.ok(ui.host.textContent!.includes(same));
  await act(async () => t.mock.timers.tick(15_000));
  assert.equal(ui.rows()[0].dataset.thoughtRow, "marker");
  await ui.close();
});

test("in the transcript a read thought stays open while it can be seen, and folds once above the view", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_000_000 });
  let report: ((entries: { isIntersecting: boolean }[]) => void) | undefined;
  Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, value: class {
    constructor(callback: typeof report) { report = callback; }
    observe() {} disconnect() { report = undefined; }
  } });
  t.after(() => { Reflect.deleteProperty(globalThis, "IntersectionObserver"); });
  const { shareGestureEnd } = await import("../viewport/whenAboveView");
  const seen = (isIntersecting: boolean) => act(async () => report!([{ isIntersecting }]));
  const row = (ui: Awaited<ReturnType<typeof mount>>) => ui.rows()[0].dataset.thoughtRow;
  const watched = async (turnKey: string) => {
    const ui = await mount();
    const natural = document.createElement("div");
    natural.setAttribute("data-chat-natural-content", "true");
    const scroller = document.createElement("div");
    scroller.append(document.createElement("div"));
    scroller.firstElementChild!.append(natural);
    document.body.append(scroller);
    natural.append(ui.host);
    const pane = { ...auto, turnKey, index: 0, reasoning: same };
    await ui.render({ ...pane, runStreaming: true });
    await ui.render(pane);
    await act(async () => t.mock.timers.tick(60_000));
    await seen(true);
    assert.equal(row(ui), "settled", "no timed fold in view");
    return { ui, scroller };
  };

  const left = await watched("leaves the view");
  let gestureEnd = Date.now() + 1_000;
  shareGestureEnd(left.scroller, () => gestureEnd);
  await seen(false);
  assert.equal(row(left.ui), "settled", "not while the reader is scrolling");
  gestureEnd = 0;
  await act(async () => t.mock.timers.tick(1_100));
  assert.equal(row(left.ui), "marker");
  await left.ui.close();

  const tapped = await watched("tapped in view");
  await click(tapped.ui.rows()[0]);
  assert.equal(row(tapped.ui), "marker", "past its reading time a tap closes it");
  assert.deepEqual(tapped.ui.states(), [false]);
  await tapped.ui.close();
});

test("on Auto one click during reading time folds the thought and the next reopens it", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const ui = await mount();
  const pane = { ...auto, turnKey: "early click", index: 0, reasoning: same };
  await ui.render({ ...pane, runStreaming: true });
  await ui.render(pane);
  assert.equal(ui.rows()[0].dataset.thoughtRow, "settled");
  assert.deepEqual(ui.states(), [true]);
  await click(ui.rows()[0]);
  assert.equal(ui.rows()[0].dataset.thoughtRow, "marker");
  assert.deepEqual(ui.states(), [false]);
  await click(ui.rows()[0]);
  assert.deepEqual(ui.states(), [true]);
  await ui.close();
});

test("without the marker (Min) a read thought still leaves nothing to see", async () => {
  const ui = await mount();
  await ui.render({ ...auto, marker: false, minimized: true, turnKey: "min", index: 0, reasoning: same });
  assert.equal(ui.rows().length, 0);
  assert.equal(ui.host.textContent, "");
  await ui.close();
});

const min = { ...auto, marker: false, minimized: true, index: 0, reasoning: same } as const;

for (const during of ["its reading time", "being written"] as const) {
  test(`on Min a thought opened during ${during} folds back when closed, and reopens`, async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_000_000 });
    const pane = { ...min, turnKey: `min ${during}` };
    let ui = await mount();
    await ui.render({ ...pane, runStreaming: true });
    if (during === "its reading time") await ui.render(pane);
    assert.deepEqual(ui.states(), [false]);
    await click(ui.rows()[0]);
    assert.deepEqual(ui.states(), [true]);
    await click(ui.rows()[0]);
    assert.deepEqual(ui.states(), [false]);

    await ui.render(pane);
    await act(async () => t.mock.timers.tick(60_000));
    assert.deepEqual(ui.states(), [false], "still there once its reading time is over");
    assert.ok(ui.host.querySelector("[data-thought-preview]"), "the same folded card");
    await click(ui.rows()[0]);
    assert.deepEqual(ui.states(), [true]);

    // The saved reply mounts a new pane for the same thought.
    for (const open of [true, false]) {
      await ui.close();
      ui = await mount();
      await ui.render(pane);
      assert.deepEqual(ui.states(), [open]);
      if (open) await click(ui.rows()[0]);
    }
    await ui.close();
  });
}

test("on Min a click opens a thought the pointer has held past its reading time", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1_000_000 });
  const pane = { ...min, turnKey: "min held" };
  const ui = await mount();
  await ui.render({ ...pane, runStreaming: true });
  await ui.render(pane);
  const over = new win.PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" });
  await act(async () => { ui.rows()[0].dispatchEvent(over as unknown as Event); });
  await act(async () => t.mock.timers.tick(60_000));
  assert.deepEqual(ui.states(), [false], "held by the pointer");
  await click(ui.rows()[0]);
  assert.deepEqual(ui.states(), [true]);
  await ui.close();
});
