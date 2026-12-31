import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act, useRef } from "react";
import { Window } from "happy-dom";
import { DeferredToolCards, findableText, useDeferredToolCard } from "./deferredToolCards";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const VIEW = 500;
const CARDS = 40;
const STEP = 100;

function Card({ id, running = false }: { id: number; running?: boolean }) {
  return useDeferredToolCard(`card-${id}`, running, () => `text of ${id}`) ?? <p data-card={id}>card {id}</p>;
}

/** Cards sit 100 px apart in a 500 px view scrolled to the end. */
async function mount(t: TestContext, { running, view = VIEW, pane = true }: { running?: number; view?: number; pane?: boolean } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  // A frame is painted at the end of every tick unless a test holds them.
  const frames = new Map<number, () => void>();
  let lastFrame = 0;
  Object.assign(globalThis, {
    requestAnimationFrame: (run: () => void) => { frames.set(++lastFrame, run); return lastFrame; },
    cancelAnimationFrame: (id: number) => { frames.delete(id); },
  });
  const paint = () => { const due = [...frames.values()]; frames.clear(); for (const run of due) run(); };
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  let scrolled = CARDS * STEP - VIEW;
  const rect = (top: number, height: number) => ({ top, bottom: top + height, height }) as DOMRect;
  function Pane() {
    const scroller = useRef<HTMLDivElement>(null);
    const cards = Array.from({ length: CARDS }, (_, i) => (
      <div key={i} ref={(slot) => {
        const box = slot?.firstElementChild;
        if (box) box.getBoundingClientRect = () => rect(i * STEP - scrolled, 30);
      }}><Card id={i} running={i === running} /></div>
    ));
    const list = <div data-scroller ref={(el) => {
      scroller.current = el;
      if (el) el.getBoundingClientRect = () => rect(0, view);
    }}>{cards}</div>;
    return pane ? <DeferredToolCards scrollerRef={scroller}>{list}</DeferredToolCards> : list;
  }
  const root = createRoot(host);
  await act(async () => root.render(<Pane />));
  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  return {
    drawn: () => [...host.querySelectorAll("[data-card]")].map((card) => Number(card.getAttribute("data-card"))),
    boxText: () => [...host.querySelectorAll("[data-tool-card-box]")].map((box) => box.textContent),
    boxes: () => host.querySelectorAll("[data-tool-card-box]").length,
    paint: () => act(async () => paint()),
    tick: (ms: number, { painted = true } = {}) => act(async () => { t.mock.timers.tick(ms); if (painted) paint(); }),
    scrollTo: (top: number) => act(async () => {
      scrolled = top;
      host.querySelector("[data-scroller]")!.dispatchEvent(new window.Event("scroll") as unknown as Event);
    }),
    press: (init: { key: string; ctrlKey?: boolean }) => act(async () => { window.dispatchEvent(new window.KeyboardEvent("keydown", init)); }),
  };
}

test("only cards near the view and running cards draw at first", async (t) => {
  const ui = await mount(t, { running: 2 });
  const drawn = ui.drawn();
  assert.ok(drawn.includes(2), "a running card is never a box");
  assert.ok(drawn.includes(CARDS - 1) && drawn.includes(CARDS - 5), "the view is drawn");
  assert.ok(!drawn.includes(10), "far cards wait");
  assert.equal(drawn.length + ui.boxes(), CARDS);
});

test("scrolling draws the cards it reaches at once", async (t) => {
  const ui = await mount(t);
  assert.ok(!ui.drawn().includes(5));
  await ui.scrollTo(500);
  assert.ok([5, 6, 7, 8, 9].every((id) => ui.drawn().includes(id)));
});

test("the rest fill in while idle, and typing holds them back", async (t) => {
  const ui = await mount(t);
  const waiting = ui.boxes();
  for (let i = 0; i < 10; i++) { await ui.tick(300); await ui.press({ key: "a" }); }
  assert.equal(ui.boxes(), waiting);
  for (let i = 0; i < 60; i++) await ui.tick(100);
  assert.equal(ui.boxes(), 0);
});

test("the pane scrolling itself does not hold the fill back", async (t) => {
  const ui = await mount(t);
  await ui.tick(5000);
  for (let i = 0; i < 60; i++) { await ui.scrollTo(CARDS * STEP - VIEW); await ui.tick(100); }
  assert.equal(ui.boxes(), 0);
});

test("a card due to fill waits for the frame, so a scroll before it is heard first", async (t) => {
  const ui = await mount(t);
  const waiting = ui.boxes();
  await ui.tick(5000, { painted: false });
  assert.equal(ui.boxes(), waiting);
  await ui.paint();
  assert.ok(ui.boxes() < waiting);
});

test("the browser's find shortcut draws every card", async (t) => {
  const ui = await mount(t);
  await ui.press({ key: "f", ctrlKey: true });
  assert.equal(ui.boxes(), 0);
});

test("without a pane or a layout to judge by, cards draw directly", async (t) => {
  assert.equal((await mount(t, { pane: false })).boxes(), 0);
  t.mock.timers.reset();
  assert.equal((await mount(t, { view: 0 })).boxes(), 0);
});

test("a waiting box holds its card's text for the browser's find, while typing too", async (t) => {
  const ui = await mount(t);
  await ui.press({ key: "a" });
  await ui.tick(310);
  assert.ok(ui.boxes() > 0);
  assert.ok(ui.boxText().every((text) => /^text of \d+$/.test(text ?? "")));
});

test("findable text holds every nested string", () => {
  assert.equal(findableText("Bash", { command: "ls", edits: [{ old: "a" }], limit: 5, flag: true }, null, "out"), "Bash ls a 5 out");
});
