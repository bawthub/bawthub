import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { useMouseDragScroll } from "./toolbarScroll";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Node: { configurable: true, value: window.Node },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("a mouse drag scrolls the row and does not press the control under it; a click still does", async () => {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  let clicks = 0;
  function Row() {
    return <div data-row {...useMouseDragScroll()}><button type="button" onClick={() => { clicks++; }}>Refresh</button></div>;
  }
  try {
    await act(async () => root.render(<Row />));
    const row = host.querySelector<HTMLElement>("[data-row]")!;
    const button = host.querySelector("button")!;
    Object.defineProperties(row, {
      scrollWidth: { value: 800 }, clientWidth: { value: 390 }, clientHeight: { value: 44 },
      scrollLeft: { value: 0, writable: true }, setPointerCapture: { value: () => {} },
    });
    const fire = (type: string, clientX: number, buttons: number) => act(async () => {
      button.dispatchEvent(new window.PointerEvent(type, { bubbles: true, clientX, clientY: 10, buttons, button: 0, pointerType: "mouse" }) as unknown as Event);
    });
    await fire("pointerdown", 300, 1); await fire("pointermove", 298, 1); await fire("pointerup", 298, 0);
    await act(async () => button.click());
    assert.equal(clicks, 1, "a small wobble is still a click");
    assert.equal(row.scrollLeft, 0);

    await fire("pointerdown", 300, 1); await fire("pointermove", 180, 1); await fire("pointerup", 180, 0);
    assert.equal(row.scrollLeft, 120);
    await act(async () => button.click());
    assert.equal(clicks, 1, "the click that ends a drag is dropped");
  } finally { await act(async () => root.unmount()); host.remove(); }
});
