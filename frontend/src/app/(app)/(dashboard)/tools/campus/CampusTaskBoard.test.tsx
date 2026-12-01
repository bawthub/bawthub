import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import { CampusTaskBoard, BOARD_SLOTS } from "./CampusTaskBoard";

test("a fresh map mount gets the flight sprite, every slot target, and art opens the popup from the sign", async () => {
  const win = new Window({ url: "https://campus.example.test/" });
  const keys = ["window", "document", "fetch", "HTMLElement", "Element", "Node", "navigator"] as const;
  const old = Object.fromEntries(keys.map((k) => [k, Reflect.get(globalThis, k)]));
  // The feed never answers here: this covers mount wiring, not the feed.
  for (const [k, v] of Object.entries({ window: win, document: win.document, HTMLElement: win.HTMLElement, Element: win.Element,
    Node: win.Node, navigator: win.navigator, IS_REACT_ACT_ENVIRONMENT: true, fetch: () => new Promise(() => {}) })) {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  try {
    // One commit: the board's effects run before any ancestor ref would attach.
    await act(async () => {
      root.render(<div className="campus-viewport"><div><CampusTaskBoard board={{ x: 12, y: 5 }} getAuthor={() => null} reducedMotion={false} /></div></div>);
    });
    const viewport = host.querySelector(".campus-viewport")!;
    assert.ok(viewport.querySelector(":scope > .campus-note-flight"), "flight sprite rides the viewport");
    assert.equal(viewport.querySelectorAll("[data-slot]").length, BOARD_SLOTS);

    const sign = viewport.querySelector("button.campus-sign")!;
    const art = viewport.querySelector("[data-campus-board] polygon")!;
    await act(async () => { art.dispatchEvent(new win.MouseEvent("click", { bubbles: true })); });
    assert.ok(win.document.querySelector("[role=dialog]"), "popup opens from the artwork");
    assert.equal(sign.getAttribute("aria-expanded"), "true");

    await act(async () => {
      win.document.activeElement?.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    assert.ok(win.document.querySelector("[role=dialog]") === null, "popup closed");
    assert.ok(win.document.activeElement === sign, "focus returns to the board sign");
  } finally {
    await act(async () => root.unmount());
    for (const [k, v] of Object.entries(old)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    await win.happyDOM.close();
  }
});
