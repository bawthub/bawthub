import assert from "node:assert/strict";
import test from "node:test";
import React, { act, createRef, useLayoutEffect, type RefObject } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import { useRowExpansion, type RowExpansion } from "./useRowExpansion";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let latest: RowExpansion;
const capture = (value: RowExpansion) => { latest = value; };
function Probe({ context, scrollRef, onValue }: { context: string; scrollRef: RefObject<HTMLDivElement | null>; onValue: (value: RowExpansion) => void }) {
  const expansion = useRowExpansion(scrollRef, context);
  useLayoutEffect(() => onValue(expansion));
  return <div ref={scrollRef}><div data-spotlight-key="a"><button data-expand-toggle /></div><div data-spotlight-key="b" /></div>;
}

async function mount() {
  const host = document.createElement("div");
  document.body.append(host as unknown as Node);
  const root = createRoot(host as unknown as HTMLElement);
  const scrollRef = createRef<HTMLDivElement>();
  const render = (context: string) => act(async () => root.render(<Probe context={context} scrollRef={scrollRef} onValue={capture} />));
  return { render, unmount: () => act(async () => root.unmount()) };
}

test("closing and reopening search, or a query round trip, never resurrects an open row", async () => {
  const view = await mount();
  const open = '["q",true]', closed = '["q",false]';
  await view.render(open);
  await act(async () => latest.toggle("a"));
  assert.deepEqual(latest.expandedKeys, ["a"]);
  await view.render(closed);
  assert.deepEqual(latest.expandedKeys, []);
  await view.render(open);
  assert.deepEqual(latest.expandedKeys, [], "reopened search starts closed");

  await act(async () => latest.set("a", true));
  await view.render('["other",true]');
  await view.render(open);
  assert.deepEqual(latest.expandedKeys, [], "A → B → A starts closed");
  await view.unmount();
});

test("rows change only through explicit set/toggle, and only the targeted row", async () => {
  const view = await mount();
  await view.render("q");
  assert.deepEqual(latest.expandedKeys, []);
  await act(async () => latest.set("a", true));
  await act(async () => latest.set("b", true));
  assert.deepEqual(latest.expandedKeys, ["a", "b"]);
  await act(async () => latest.toggle("a"));
  assert.deepEqual(latest.expandedKeys, ["b"]);
  assert.equal(latest.isExpandable("a"), true);
  assert.equal(latest.isExpandable("b"), false, "no toggle rendered → not expandable");
  await view.unmount();
});
