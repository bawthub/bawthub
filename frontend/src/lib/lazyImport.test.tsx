import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";

const win = new Window({ url: "http://localhost/" });
for (const [key, value] of Object.entries({
  window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, key, { configurable: true, value });

const idle: Array<() => void> = [];
Object.defineProperty(win, "requestIdleCallback", { configurable: true, value: (callback: () => void) => idle.push(callback) });

test("a component shows its fallback until its code arrives, and none once it has", async () => {
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const { default: dynamic } = await import("./lazyImport");
  let arrive!: () => void;
  const Late = dynamic<{ name: string }>(
    () => new Promise((resolve) => { arrive = () => resolve({ default: ({ name }) => <p>{name}</p> }); }),
    { loading: ({ name }) => <i>loading {name}</i> },
  );
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<Late name="first" />));
  assert.equal(host.textContent, "loading first");
  await act(async () => { arrive(); });
  assert.equal(host.textContent, "first");

  // Committed synchronously: a suspended render would show its fallback here.
  const second = document.createElement("div");
  const again = createRoot(second);
  flushSync(() => again.render(<Late name="second" />));
  assert.equal(second.textContent, "second");
  await act(async () => { root.unmount(); again.unmount(); });
});

test("idle preloading takes one chunk at a time, survives a failure, and stops", async () => {
  const { default: dynamic, preloadWhenIdle } = await import("./lazyImport");
  const asked: string[] = [];
  const chunk = (name: string, fails = false) => dynamic(async () => {
    asked.push(name);
    if (fails) throw new Error("offline");
    return { default: () => null };
  }, { preload: true });
  chunk("a", true); chunk("b"); chunk("c");
  const runIdle = async () => { idle.shift()?.(); await new Promise((resolve) => setImmediate(resolve)); };

  const stop = preloadWhenIdle();
  assert.deepEqual(asked, [], "nothing is fetched before the browser is idle");
  await runIdle();
  assert.deepEqual(asked, ["a"]);
  await runIdle();
  assert.deepEqual(asked, ["a", "b"], "a failed chunk doesn't end the queue");
  stop();
  await runIdle();
  assert.deepEqual(asked, ["a", "b"]);
});
