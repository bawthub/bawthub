import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import React, { act, useRef } from "react";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/chat", width: 390, height: 800 });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Element: { configurable: true, value: window.Element },
  Node: { configurable: true, value: window.Node },
  Event: { configurable: true, value: window.Event },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => window.close());

let createRoot: typeof import("react-dom/client").createRoot;
let mod: typeof import("./useSheetPullToClose");
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  mod = await import("./useSheetPullToClose");
});

function Sheet({ onClose }: { onClose: () => void }) {
  const backdrop = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  mod.useSheetPullToClose(panel, backdrop, onClose);
  return (
    <div ref={backdrop}>
      <div ref={panel} data-testid="panel">
        <button type="button" data-testid="tile">tile</button>
        <input type="range" data-testid="slider" />
      </div>
    </div>
  );
}

function touch(el: Element, type: string, y: number, timeStamp: number) {
  const ev = new window.Event(type, { bubbles: true, cancelable: true }) as unknown as Event;
  Object.defineProperty(ev, "touches", { value: type === "touchend" ? [] : [{ clientX: 100, clientY: y }] });
  Object.defineProperty(ev, "timeStamp", { value: timeStamp });
  el.dispatchEvent(ev);
  return ev;
}

/** Returns whether any move was claimed (preventDefault). */
function drag(el: Element, from: number, to: number, { holdMs = 0, stepMs = 16, steps = 6 } = {}) {
  let t = 1000;
  let claimed = false;
  touch(el, "touchstart", from, t);
  t += holdMs;
  for (let i = 1; i <= steps; i++) {
    t += stepMs;
    claimed = touch(el, "touchmove", from + ((to - from) * i) / steps, t).defaultPrevented || claimed;
  }
  touch(el, "touchend", to, t + 10);
  return claimed;
}

const settle = () => new Promise((r) => setTimeout(r, 260));

async function mount() {
  let closes = 0;
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as globalThis.HTMLElement);
  await act(async () => { root.render(<Sheet onClose={() => { closes++; }} />); });
  const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as unknown as globalThis.HTMLElement;
  return { q, closes: () => closes, unmount: () => act(() => root.unmount()) };
}

test("release rule: past the distance, or a flick, closes", () => {
  assert.equal(mod.pullDecision(mod.PULL_CLOSE_DISTANCE_PX, 0), "close");
  assert.equal(mod.pullDecision(40, 0.1), "spring");
  assert.equal(mod.pullDecision(40, 1.2), "close");
  assert.equal(mod.pullDecision(10, 2), "spring");
});

test("a long drag down from the top closes and claims the move", async () => {
  const s = await mount();
  assert.equal(drag(s.q("tile"), 100, 300, { stepMs: 40 }), true);
  await settle();
  assert.equal(s.closes(), 1);
  await s.unmount();
});

test("a short slow drag springs back", async () => {
  const s = await mount();
  drag(s.q("tile"), 100, 140, { stepMs: 80 });
  await settle();
  assert.equal(s.closes(), 0);
  assert.equal(s.q("panel").style.transform, "");
  await s.unmount();
});

test("slider, hold-to-drag, upward drag and a scrolled panel never pull", async () => {
  const s = await mount();
  assert.equal(drag(s.q("slider"), 100, 300), false);
  assert.equal(drag(s.q("tile"), 100, 300, { holdMs: 350 }), false);
  assert.equal(drag(s.q("tile"), 300, 100), false);
  Object.defineProperty(s.q("panel"), "scrollTop", { configurable: true, value: 50 });
  assert.equal(drag(s.q("tile"), 100, 300), false);
  await settle();
  assert.equal(s.closes(), 0);
  await s.unmount();
});
