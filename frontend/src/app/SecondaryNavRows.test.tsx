import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import { renderToStaticMarkup } from "react-dom/server";
import SecondaryNavRows, { FilterCount, sharesOneRow } from "./SecondaryNavRows";

const window = new Window({ url: "http://localhost/repos" });
const observers = new Set<() => void>();
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Element: { configurable: true, value: window.Element },
  Node: { configurable: true, value: window.Node },
  ResizeObserver: { configurable: true, value: class {
    constructor(private readonly run: () => void) {}
    observe() { observers.add(this.run); }
    disconnect() { observers.delete(this.run); }
  } },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("one row needs every tab and control at normal size, plus the gap and padding", () => {
  const need = 200 + 500 + 24 + 12;
  assert.equal(sharesOneRow({ tabs: 200, toolbar: [500], available: need }), true);
  assert.equal(sharesOneRow({ tabs: 200, toolbar: [500], available: need - 1 }), false);
  assert.equal(sharesOneRow({ tabs: 200, toolbar: [100, 392], available: need }), true, "views and controls count their gap");
  assert.equal(sharesOneRow({ tabs: 0, toolbar: [10], available: 2000 }), false, "unmeasured tabs");
  assert.equal(sharesOneRow({ tabs: 200, toolbar: [], available: 2000 }), false, "no toolbar");
});

test("resizing the pane joins and splits the rows without remounting a control", async () => {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  let pane = 390;
  const rect = window.HTMLElement.prototype.getBoundingClientRect;
  window.HTMLElement.prototype.getBoundingClientRect = function (this: { hasAttribute(name: string): boolean }) {
    const width = this.hasAttribute("data-natural-tabs") ? 150 : this.hasAttribute("data-toolbar-part") ? 650 : 0;
    return { width, height: 0, left: 0, right: width, top: 0, bottom: 0, x: 0, y: 0 } as ReturnType<typeof rect>;
  };
  Object.defineProperty(window.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => pane });
  const resize = (width: number) => act(async () => { pane = width; for (const run of [...observers]) run(); });
  const rows = () => host.querySelector("[data-nav-rows]")?.getAttribute("data-nav-rows");
  try {
    await act(async () => root.render(<MemoryRouter>
      <SecondaryNavRows left={<span data-natural-tabs>Changes Files</span>} right={<input type="search" />} rightLabel="Repository options" />
    </MemoryRouter>));
    assert.equal(rows(), "two");
    const input = host.querySelector("input");
    assert.ok(input); input.value = "typed";
    await resize(1440);
    assert.equal(rows(), "one");
    await resize(720);
    assert.equal(rows(), "two");
    assert.ok(host.querySelector("input") === input, "same field, so typed text and focus survive");
    assert.equal(host.querySelector('[role="toolbar"]')?.getAttribute("aria-label"), "Repository options");
  } finally {
    await act(async () => root.unmount()); host.remove();
    window.HTMLElement.prototype.getBoundingClientRect = rect;
  }
});

test("the filter count names what narrows the page and is absent by default", () => {
  assert.equal(FilterCount({ count: 0 }), null);
  assert.match(renderToStaticMarkup(<FilterCount count={1} />), />1 filter</);
  assert.match(renderToStaticMarkup(<FilterCount count={2} />), />2 filters</);
});
