import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

const win = new Window({ url: "http://localhost/avatar" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, localStorage: { configurable: true, value: win.localStorage },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
let phone = false;
win.matchMedia = (() => ({ matches: phone, addEventListener() {}, removeEventListener() {} })) as unknown as typeof win.matchMedia;

let saved: unknown;
const writes: unknown[] = [];
mock.module("@/lib/preferences", { namedExports: { usePreferences: () => ({
  loading: false,
  get: (_key: string, fallback: unknown) => (saved === undefined ? fallback : saved),
  set: (_key: string, value: unknown) => writes.push(value),
}) } });

let useClipBar: typeof import("./ClipReview").useClipBar;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ useClipBar } = await import("./ClipReview"));
  ({ createRoot } = await import("react-dom/client"));
});

/** Every value the bar's switch had, from the very first drawing on. */
function states(on: { phone: boolean; saved?: unknown; local?: string }): boolean[] {
  ({ phone, saved } = { saved: undefined, ...on });
  localStorage.clear();
  if (on.local) localStorage.setItem("bawthub.avatar.clipBar", on.local);
  const seen: boolean[] = [];
  function Probe() { seen.push(useClipBar()[0]); return null; }
  const root = createRoot(win.document.createElement("div") as unknown as Element);
  act(() => root.render(<Probe />));
  act(() => root.unmount());
  return [...new Set(seen)];
}

test("the clip bar starts off at every width until someone chooses (TASK-4212)", () => {
  assert.deepEqual(states({ phone: true }), [false], "never flashes on first");
  assert.deepEqual(states({ phone: false }), [false]);
  assert.deepEqual(states({ phone: true, saved: true }), [true], "a saved choice wins");
  assert.deepEqual(states({ phone: false, saved: true }), [true]);
  assert.deepEqual(states({ phone: false, saved: false }), [false]);
  assert.deepEqual(states({ phone: true, local: "on" }), [true], "so does this device's older one");
  assert.deepEqual(states({ phone: false, local: "off" }), [false]);
  assert.deepEqual(writes, [], "the default is never saved");
});
