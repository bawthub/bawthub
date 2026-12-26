import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import "../../../../scripts/node-test-css.mjs";

// Layout/real glass is browser-verified; native Node only exercises interactions.
const browser = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: browser },
  document: { configurable: true, value: browser.document },
  HTMLElement: { configurable: true, value: browser.HTMLElement },
  Node: { configurable: true, value: browser.Node },
  Event: { configurable: true, value: browser.Event },
  CustomEvent: { configurable: true, value: browser.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("tail-only activity inspector shows just Latest", async () => {
  const { default: ScrollToBottomButton } = await import("./ScrollToBottomButton");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let follows = 0;
  const follow = () => { follows++; };
  const latest = () => {
    const found = host.querySelector<HTMLButtonElement>('[aria-label="Follow latest message"]');
    assert.ok(found);
    return found;
  };
  try {
    await act(async () => root.render(<ScrollToBottomButton show isLocked onClick={follow} bottomOffset={8} />));
    assert.equal(host.querySelectorAll("button").length, 1);
    await act(async () => latest().click());
    assert.equal(follows, 1);
    await act(async () => root.render(<ScrollToBottomButton show={false} isLocked={false} onClick={follow} bottomOffset={8} />));
    assert.equal(host.childElementCount, 0);
    await act(async () => root.render(<ScrollToBottomButton show isLocked onClick={follow} bottomOffset={8} />));
    await act(async () => latest().click());
    assert.equal(follows, 2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
