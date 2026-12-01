import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import React, { act, useRef } from "react";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/chat", width: 390, height: 844 });
const observers: RecordingResizeObserver[] = [];
class RecordingResizeObserver {
  targets = new Set<Element>();
  constructor(readonly callback: () => void) { observers.push(this); }
  observe(el: Element) { this.targets.add(el); }
  unobserve(el: Element) { this.targets.delete(el); }
  disconnect() { this.targets.clear(); }
}
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  Element: { configurable: true, value: window.Element },
  Node: { configurable: true, value: window.Node },
  ResizeObserver: { configurable: true, value: RecordingResizeObserver },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => window.close());

let createRoot: typeof import("react-dom/client").createRoot;
let Panel: typeof import("./AnchoredChatActionsPanel").default;
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  ({ default: Panel } = await import("./AnchoredChatActionsPanel"));
});

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;

test("the open menu follows the composer when a growing draft moves its top", async () => {
  let composerTop = 750;
  // A parent's ref attaches after its children's layout effects, so mock the composer on the prototype.
  const proto = window.HTMLElement.prototype as unknown as { getBoundingClientRect(this: Element): DOMRect };
  const original = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function (this: Element) {
    return this.hasAttribute("data-composer-column") ? rect(8, composerTop, 374, 836 - composerTop) : original.call(this);
  };
  function Harness() {
    const trigger = useRef<HTMLButtonElement>(null);
    const setTrigger = (el: HTMLButtonElement | null) => {
      trigger.current = el;
      if (el) el.getBoundingClientRect = () => rect(259, 793, 36, 36); // stays in the lower row
    };
    return <div data-composer-column>
      <button ref={setTrigger} type="button">Menu</button>
      <Panel triggerRef={trigger}><p>menu</p></Panel>
    </div>;
  }
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () => root.render(<Harness />));
  const panel = () => document.querySelector("[data-composer-actions-panel]") as unknown as HTMLElement;
  assert.equal(panel().style.bottom, `${844 - 750 + 8}px`);

  const column = document.querySelector("[data-composer-column]") as unknown as Element;
  const watching = observers.find((o) => o.targets.has(column));
  assert.ok(watching, "the composer itself is observed, not only the trigger");
  composerTop = 697;
  await act(async () => watching.callback());
  assert.equal(panel().style.bottom, `${844 - 697 + 8}px`);
  await act(async () => root.unmount());
  proto.getBoundingClientRect = original;
});
