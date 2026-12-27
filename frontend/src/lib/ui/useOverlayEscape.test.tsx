import assert from "node:assert/strict";
import test, { after } from "node:test";
import React, { act, useRef, useState } from "react";
import { Window } from "happy-dom";
import { closeTopOverlay } from "./overlayStack";
import { useOverlayEscape } from "./useOverlayEscape";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  Node: { configurable: true, value: window.Node },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => window.close());

const page = window as unknown as EventTarget;
const escape = (win: Window) => act(async () => {
  win.document.body.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
});
const back = async () => {
  let closed = false;
  await act(async () => { closed = closeTopOverlay(page); });
  return closed;
};

async function mount(ui: React.ReactElement, doc: Window["document"] = window.document) {
  const { createRoot } = await import("react-dom/client");
  const host = doc.createElement("div");
  doc.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(ui));
  return { host, root };
}

function Layer({ name, onClose }: { name: string; onClose: (name: string) => void }) {
  // A new callback every render, as components write it.
  useOverlayEscape(true, () => onClose(name));
  return <i>{name}</i>;
}

function Layers() {
  const [open, setOpen] = useState<string[]>([]);
  return <>
    <button onClick={() => setOpen((o) => [...o, o.length ? "menu" : "popup"])} />
    {open.map((name) => <Layer key={name} name={name} onClose={(n) => setOpen((o) => o.filter((x) => x !== n))} />)}
  </>;
}

for (const [how, press] of [["Escape", () => escape(window)], ["Back", back]] as const) {
  test(`${how} closes a menu opened in a popup before the popup`, async () => {
    const { host, root } = await mount(<Layers />);
    const openNext = () => act(async () => host.querySelector("button")!.click());
    await openNext();
    // Opening the menu re-renders the popup, which must keep its place under it.
    await openNext();
    assert.equal(host.textContent, "popupmenu");
    await press();
    assert.equal(host.textContent, "popup");
    await press();
    assert.equal(host.textContent, "");
    assert.equal(await back(), false, "nothing left to close");
    await act(async () => root.unmount());
  });
}

test("the latest callback runs, and a closed or unmounted layer takes no Escape", async () => {
  const calls: string[] = [];
  function One({ open, tag }: { open: boolean; tag: string }) {
    useOverlayEscape(open, () => calls.push(tag));
    return null;
  }
  const { root } = await mount(<One open tag="first" />);
  await act(async () => root.render(<One open tag="second" />));
  await escape(window);
  assert.deepEqual(calls, ["second"]);
  await act(async () => root.render(<One open={false} tag="third" />));
  assert.equal(await back(), false);
  await act(async () => root.render(<One open tag="fourth" />));
  await act(async () => root.unmount());
  assert.equal(await back(), false);
  assert.deepEqual(calls, ["second"]);
});

test("`within` a pop-out window, only that window's Escape closes the layer", async () => {
  const popOut = new Window({ url: "http://localhost/" });
  let closed = 0;
  function Menu() {
    const ref = useRef<HTMLDivElement>(null);
    useOverlayEscape(true, () => { closed += 1; }, { within: ref });
    return <div ref={ref} />;
  }
  const { root } = await mount(<Menu />, popOut.document);
  await escape(window);
  assert.equal(closed, 0);
  await escape(popOut);
  assert.equal(closed, 1);
  await act(async () => root.unmount());
  popOut.close();
});
