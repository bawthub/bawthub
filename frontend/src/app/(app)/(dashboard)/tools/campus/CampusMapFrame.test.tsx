import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import { CampusMapFrame } from "./CampusMapFrame";

test("fullscreen portals one scene across the viewport, closes on Escape and restores trigger focus", async () => {
  const win = new Window({ url: "https://campus.example.test/" });
  const old = {
    window: globalThis.window, document: globalThis.document,
    HTMLElement: globalThis.HTMLElement, ResizeObserver: globalThis.ResizeObserver,
  };
  Object.assign(globalThis, {
    window: win, document: win.document, HTMLElement: win.HTMLElement,
    ResizeObserver: win.ResizeObserver, IS_REACT_ACT_ENVIRONMENT: true,
  });
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  try {
    await act(async () => {
      root.render(<CampusMapFrame portrait aspectRatio="3 / 4">
        {(portrait) => <div data-test-scene data-portrait={portrait}>live scene</div>}
      </CampusMapFrame>);
    });
    const trigger = host.querySelector("button")!;
    assert.ok(trigger);
    assert.equal(trigger.getAttribute("aria-label"), "Open fullscreen Campus");
    trigger.focus();
    await act(async () => trigger.click());
    const dialog = win.document.querySelector('[role="dialog"][aria-label="Fullscreen Campus"]')!;
    assert.ok(dialog);
    assert.equal(host.contains(dialog), false, "fullscreen must escape a split-pane containing block");
    assert.equal(win.document.querySelectorAll("[data-test-scene]").length, 1, "do not duplicate the live scene");
    assert.ok(dialog.querySelector("[data-test-scene]"));
    assert.equal(dialog.getAttribute("aria-modal"), "true");
    await act(async () => {
      win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    assert.ok(win.document.querySelector('[role="dialog"]') === null);
    assert.equal(host.querySelectorAll("[data-test-scene]").length, 1);
    assert.ok(win.document.activeElement === trigger);
    await act(async () => trigger.click());
    const exit = [...win.document.querySelectorAll("button")].find((b) => b.textContent?.includes("Exit fullscreen"))!;
    await act(async () => exit.click());
    assert.ok(win.document.querySelector('[role="dialog"]') === null);
    assert.ok(win.document.activeElement === trigger);
  } finally {
    await act(async () => root.unmount());
    Object.assign(globalThis, old);
    await win.happyDOM.close();
  }
});
