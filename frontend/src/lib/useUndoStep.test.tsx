import assert from "node:assert/strict";
import test, { before, beforeEach } from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/tools/settings/appearance" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Node: { configurable: true, value: window.Node },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let createRoot: typeof import("react-dom/client").createRoot;
let undoLib: typeof import("./useUndoStep");
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  undoLib = await import("./useUndoStep");
});

type Step = ReturnType<typeof undoLib.useUndoStep<string>>;
let step: Step;
let value: string | null;
let mounts = 0;

/** Renders one control on a fresh undo key and returns helpers to drive it. */
async function mount(initial: string | null) {
  const key = `test:${mounts++}`;
  function Control() {
    const [saved, setSaved] = useState<string | null>(initial);
    value = saved;
    step = undoLib.useUndoStep<string>(key, saved, setSaved);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Control />));
  return key;
}
const run = (fn: () => void) => act(async () => fn());

beforeEach(() => { value = null; });

test("one drag is one step, and undo returns to default rather than a copy of it", async () => {
  const key = await mount(null);
  assert.equal(step.canUndo, false);
  await run(() => step.dragProps.onPointerDownCapture());
  for (const color of ["#111111", "#222222", "#333333"]) await run(() => step.change(color, "drag"));
  await run(() => step.dragProps.onPointerUp());
  assert.equal(value, "#333333");
  assert.equal(JSON.parse(localStorage.getItem(undoLib.UNDO_STORAGE_KEY)!)[key], null);
  await run(() => step.undo());
  assert.equal(value, null);
  assert.equal(step.canUndo, false, "nothing left to undo");
});

test("a second drag undoes to the end of the first", async () => {
  await mount(null);
  for (const color of ["#111111", "#222222"]) {
    await run(() => step.dragProps.onPointerDownCapture());
    await run(() => step.change(color, "drag"));
    await run(() => step.dragProps.onPointerUp());
  }
  await run(() => step.undo());
  assert.equal(value, "#111111");
});

test("a blur that lands after the press does not split the drag", async () => {
  await mount("#aaaaaa");
  await run(() => step.change("#bbbbbb", "text"));
  await run(() => step.dragProps.onPointerDownCapture());
  await run(() => step.change("#cccccc", "drag"));
  await run(() => { step.endStep("text"); step.dragProps.onBlur(); });
  await run(() => step.change("#dddddd", "drag"));
  await run(() => step.undo());
  assert.equal(value, "#bbbbbb");
});

test("typing in the field is one step until it is left", async () => {
  await mount("#aaaaaa");
  await run(() => step.change("#aabbcc", "text"));
  await run(() => step.change("#abcdef", "text"));
  await run(() => step.endStep("text"));
  await run(() => step.undo());
  assert.equal(value, "#aaaaaa");
});

test("Default can be undone", async () => {
  await mount("#aaaaaa");
  await run(() => step.changeOnce(null));
  assert.equal(value, null);
  await run(() => step.undo());
  assert.equal(value, "#aaaaaa");
});
