import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import React, { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { useBottomStack } from "./useBottomStack";

const dom = new Window();
const observers: (() => void)[] = [];
Object.defineProperties(globalThis, {
  window: { configurable: true, value: dom },
  document: { configurable: true, value: dom.document },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  ResizeObserver: { configurable: true, value: class { constructor(run: () => void) { observers.push(run); } observe() {} disconnect() {} } },
});
// happy-dom has no layout: rows stack by their data-h, and a wrapper is as tall as its rows.
const height = (el: Element): number => el.children.length ? [...el.children].reduce((sum, c) => sum + height(c), 0) : Number(el.getAttribute("data-h") ?? 0);
const top = (el: Element): number => {
  if (!el.parentElement) return 0;
  let y = top(el.parentElement);
  for (let s = el.previousElementSibling; s; s = s.previousElementSibling) y += height(s);
  return y;
};
Object.defineProperty(dom.Element.prototype, "getBoundingClientRect", { value(this: Element) { return { top: top(this), height: height(this) }; } });

function Pane({ strip, bar }: { strip?: boolean; bar?: "navigator" | "files" | "queue" | "open queue" }) {
  const stack = useRef<HTMLDivElement>(null);
  const height = useBottomStack(stack);
  return <div id="pane" data-stack-height={height}><div ref={stack}>
    {strip && <div data-h="68" />}
    <div><div>
      {bar === "navigator" && <div data-chat-navigator="" data-h="45" />}
      {bar === "files" && <div data-changed-files-dock="" data-h="47" />}
      {bar?.endsWith("queue") && <div data-queue-dock="" data-open={bar === "open queue" ? "" : undefined} data-h="46" />}
      <div data-h="100" />
    </div></div>
  </div></div>;
}

const host = document.body.appendChild(document.createElement("div"));
let root: Root = createRoot(host);
afterEach(() => { act(() => root.unmount()); root = createRoot(host); observers.length = 0; });
const show = (props: Parameters<typeof Pane>[0]) => {
  act(() => root.render(<Pane {...props} />));
  const pane = document.getElementById("pane")!;
  return [pane.style.getPropertyValue("--chat-history-overlap"), pane.dataset.stackHeight];
};

test("messages slide under the docked bar only while it is the first row (TASK-4312)", () => {
  assert.deepEqual(show({ bar: "navigator" }), ["45px", "145"]);
  // Stop holds the queue: its strip lands on top of the bar and must stay clear.
  assert.deepEqual(show({ bar: "navigator", strip: true }), ["0px", "213"]);
  assert.deepEqual(show({ bar: "files" }), ["47px", "147"]);
  assert.deepEqual(show({ bar: "queue" }), ["46px", "146"]);
  assert.deepEqual(show({ bar: "open queue" }), ["0px", "146"], "an open queue is read, not looked through");
  assert.deepEqual(show({}), ["0px", "100"]);
});

test("a row that comes on its own is caught by the resize", () => {
  show({ bar: "navigator" });
  const pane = document.getElementById("pane")!;
  const strip = document.createElement("div");
  strip.setAttribute("data-h", "68");
  pane.firstElementChild!.prepend(strip);
  act(() => observers.forEach(run => run()));
  assert.equal(pane.style.getPropertyValue("--chat-history-overlap"), "0px");
  assert.equal(pane.dataset.stackHeight, "213");
  strip.remove();
});
