import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { observeMotionVisibility, useStateChangePulse } from "./motion";

const win = new Window();
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

function environment() {
  let hidden = false;
  let reduced = false;
  const media = new win.EventTarget();
  Object.defineProperty(media, "matches", { get: () => reduced });
  Object.defineProperty(win.document, "hidden", { configurable: true, get: () => hidden });
  win.matchMedia = (() => media) as unknown as typeof win.matchMedia;
  return {
    hide(value: boolean) { hidden = value; win.document.dispatchEvent(new win.Event("visibilitychange")); },
    reduce(value: boolean) { reduced = value; media.dispatchEvent(new win.Event("change")); },
  };
}

test("loops wait for intersection, pause on hidden/reduced/offscreen, and clean up", () => {
  const env = environment();
  let intersect!: (entries: { isIntersecting: boolean }[]) => void;
  let disconnected = false;
  Object.defineProperty(win, "IntersectionObserver", { configurable: true, value: class {
    constructor(cb: typeof intersect) { intersect = cb; }
    observe() {}
    disconnect() { disconnected = true; }
  } });
  const element = win.document.createElement("button");
  const cleanup = observeMotionVisibility(element as unknown as HTMLElement);
  assert.equal(element.dataset.motionPaused, "true", "no initial offscreen loop");
  intersect([{ isIntersecting: true }]); assert.equal(element.dataset.motionPaused, "false");
  env.hide(true); assert.equal(element.dataset.motionPaused, "true");
  env.hide(false); assert.equal(element.dataset.motionPaused, "false");
  env.reduce(true); assert.equal(element.dataset.motionPaused, "true");
  env.reduce(false); assert.equal(element.dataset.motionPaused, "false");
  intersect([{ isIntersecting: false }]); assert.equal(element.dataset.motionPaused, "true");
  cleanup(); assert.equal(disconnected, true);
  assert.equal(element.dataset.motionPaused, undefined);
  env.hide(true); env.reduce(true);
  assert.equal(element.dataset.motionPaused, undefined, "listeners removed");
});

test("state pulses replay only on changes and cancel on hide, reduced motion and unmount", async () => {
  const env = environment();
  const { createRoot } = await import("react-dom/client");
  let starts = 0, cancels = 0;
  const proto = win.HTMLElement.prototype;
  proto.getBoundingClientRect = () => new win.DOMRect(10, 10, 10, 10);
  Object.defineProperty(proto, "animate", { configurable: true, value: (_frames: unknown, options: KeyframeAnimationOptions) => {
    starts++; assert.equal(options.duration, 240); assert.equal(options.iterations, undefined);
    return { cancel: () => { cancels++; } };
  } });
  function Dot({ state }: { state: string }) {
    const ref = useStateChangePulse<HTMLSpanElement>(state);
    return <span ref={ref}>State</span>;
  }
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const render = (state: string) => act(async () => { root.render(<Dot state={state} />); });
  await render("attention"); assert.equal(starts, 1);
  await render("attention"); assert.equal(starts, 1, "ordinary rerender cannot replay");
  await render("error"); assert.equal(starts, 2);
  env.hide(true); assert.ok(cancels >= 2);
  await render("offline"); assert.equal(starts, 2, "hidden entry suppressed");
  env.hide(false); assert.equal(starts, 2, "no delayed replay on return");
  env.reduce(true); await render("attention"); assert.equal(starts, 2);
  env.reduce(false); await render("busy"); assert.equal(starts, 3);
  env.reduce(true); const beforeUnmount = cancels; assert.ok(beforeUnmount >= 3);
  await act(async () => root.unmount()); assert.ok(cancels > beforeUnmount);
  host.remove();
});
